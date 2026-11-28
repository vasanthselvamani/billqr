import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export interface DailySalesPoint {
  dateKey: string;
  dayLabel: string;
  fullDate: string;
  revenue: number;
  gst: number;
  billCount: number;
  avgBill: number;
  isToday: boolean;
}

export interface DailySalesChartPayload {
  monthKey: string;
  monthLabel: string;
  isCurrentMonth: boolean;
  currency: string;
  totalRevenue: number;
  activeBillsCount: number;
  peakDay: {
    fullDate: string;
    revenue: number;
  } | null;
  days: DailySalesPoint[];
  onResetCurrentMonth?: () => void;
}

declare global {
  interface Window {
    __LEDGERPOINT_CHART_PAYLOAD__?: DailySalesChartPayload;
    LedgerPointChart?: {
      render: (payload: DailySalesChartPayload) => void;
    };
  }
}

function formatCurrency(amount: number, currency: string): string {
  const val = Number(amount) || 0;
  const sign = val < 0 ? '-' : '';
  return `${sign}${currency}${Math.abs(val).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatAxisCurrency(value: number, currency: string): string {
  const num = Number(value) || 0;
  if (num === 0) return `${currency}0`;
  if (num >= 1000000) return `${currency}${(num / 1000000).toFixed(1)}M`;
  if (num >= 1000) {
    const compact = num / 1000;
    return `${currency}${compact % 1 === 0 ? compact.toFixed(0) : compact.toFixed(1)}k`;
  }
  return `${currency}${Math.round(num)}`;
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{ payload: DailySalesPoint }>;
  currency: string;
}

function DailyRevenueTooltip({ active, payload, currency }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) {
    return null;
  }

  const point = payload[0].payload;
  return (
    <div className="chart-tooltip">
      <div className="chart-tooltip-date">
        {point.fullDate}
        {point.isToday ? ' · Today' : ''}
      </div>
      <div className="chart-tooltip-row primary">
        <span>Net Revenue</span>
        <strong className="mono">{formatCurrency(point.revenue, currency)}</strong>
      </div>
      <div className="chart-tooltip-row">
        <span>Active Bills</span>
        <strong className="mono">{point.billCount}</strong>
      </div>
      <div className="chart-tooltip-row">
        <span>GST Collected</span>
        <strong className="mono">{formatCurrency(point.gst, currency)}</strong>
      </div>
      <div className="chart-tooltip-row">
        <span>Avg. Bill</span>
        <strong className="mono">
          {point.billCount > 0 ? formatCurrency(point.avgBill, currency) : '—'}
        </strong>
      </div>
    </div>
  );
}

function DailySalesBarChart() {
  const [data, setData] = useState<DailySalesChartPayload | null>(
    () => window.__LEDGERPOINT_CHART_PAYLOAD__ || null
  );
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setPrefersReducedMotion(mq.matches);
    const onMotionChange = (e: MediaQueryListEvent) => setPrefersReducedMotion(e.matches);
    mq.addEventListener('change', onMotionChange);

    const applyPayload = (payload: DailySalesChartPayload) => {
      setData({ ...payload, days: [...payload.days] });
    };

    window.LedgerPointChart = {
      render: applyPayload,
    };

    const onCustomUpdate = (e: Event) => {
      const customEvent = e as CustomEvent<DailySalesChartPayload>;
      if (customEvent.detail) {
        applyPayload(customEvent.detail);
      }
    };
    window.addEventListener('ledgerpoint:chart-update', onCustomUpdate);

    if (window.__LEDGERPOINT_CHART_PAYLOAD__) {
      applyPayload(window.__LEDGERPOINT_CHART_PAYLOAD__);
    }

    return () => {
      mq.removeEventListener('change', onMotionChange);
      window.removeEventListener('ledgerpoint:chart-update', onCustomUpdate);
    };
  }, []);

  if (!data) {
    return (
      <div className="empty-state">
        <div className="empty-state-title">Loading daily sales chart...</div>
      </div>
    );
  }

  const hasSales = data.totalRevenue > 0;

  return (
    <div>
      <div className="chart-header">
        <div>
          <h2 className="panel-title">Daily Sales Revenue — {data.monthLabel}</h2>
          <div className="chart-meta">
            <span>Completed bills only</span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="mono">{data.activeBillsCount}</strong>{' '}
              active bill{data.activeBillsCount === 1 ? '' : 's'}
            </span>
            {data.peakDay && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  Peak: <strong>{data.peakDay.fullDate}</strong>{' '}
                  <span className="mono">
                    ({formatCurrency(data.peakDay.revenue, data.currency)})
                  </span>
                </span>
              </>
            )}
          </div>
        </div>
        {!data.isCurrentMonth && typeof data.onResetCurrentMonth === 'function' && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={data.onResetCurrentMonth}
          >
            Jump to current month
          </button>
        )}
      </div>

      {!hasSales ? (
        <div className="empty-state">
          <div className="empty-state-title">
            No completed sales recorded for {data.monthLabel}
          </div>
          Complete a bill or select another month to view daily revenue bars.
        </div>
      ) : (
        <div
          className="chart-canvas-wrap"
          role="img"
          aria-label={`Bar chart of daily sales revenue for ${data.monthLabel}`}
        >
          <ResponsiveContainer width="100%" height={280} minWidth={0}>
            <BarChart
              data={data.days}
              margin={{ top: 8, right: 8, left: 4, bottom: 4 }}
              barCategoryGap="22%"
            >
              <CartesianGrid
                vertical={false}
                stroke="#DDE4DA"
                strokeDasharray="3 3"
              />
              <XAxis
                dataKey="dayLabel"
                axisLine={{ stroke: '#DDE4DA' }}
                tickLine={false}
                interval="preserveStartEnd"
                minTickGap={8}
                tick={{
                  fill: '#4B615B',
                  fontSize: 11.5,
                  fontFamily: "'IBM Plex Mono', monospace",
                }}
              />
              <YAxis
                axisLine={false}
                tickLine={false}
                width={64}
                tickFormatter={(v: number) => formatAxisCurrency(v, data.currency)}
                tick={{
                  fill: '#4B615B',
                  fontSize: 11.5,
                  fontFamily: "'IBM Plex Mono', monospace",
                }}
              />
              <Tooltip
                cursor={{ fill: 'rgba(20, 134, 109, 0.08)' }}
                content={<DailyRevenueTooltip currency={data.currency} />}
              />
              <Bar
                dataKey="revenue"
                name="Daily Revenue"
                radius={[5, 5, 0, 0]}
                maxBarSize={32}
                isAnimationActive={!prefersReducedMotion}
                animationDuration={320}
              >
                {data.days.map((entry) => (
                  <Cell
                    key={entry.dateKey}
                    fill={entry.isToday ? '#142C2A' : '#14866D'}
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

function mountReportsChart() {
  const rootEl = document.getElementById('reports-chart-root');
  if (!rootEl) return;
  const root = createRoot(rootEl);
  root.render(<DailySalesBarChart />);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountReportsChart);
} else {
  mountReportsChart();
}
