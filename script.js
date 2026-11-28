/* ==========================================================================
   LedgerPoint Retail Billing System — Vanilla JavaScript Application
   Pure ES6+ (No Frameworks, No Backend) · localStorage JSON Persistence
   ========================================================================== */

(function () {
  'use strict';

  /* ========================================================================
     1. CONSTANTS & STORAGE KEYS
     ======================================================================== */
  const STORAGE_KEYS = {
    PRODUCTS: 'retail_products',
    BILLS: 'retail_bills',
    CUSTOMERS: 'retail_customers',
    SETTINGS: 'retail_settings',
    MOVEMENTS: 'retail_stock_movements',
    MONTHLY_CSV: 'retail_monthly_daily_csv',
  };

  const VIEW_TITLES = {
    dashboard: 'Dashboard',
    billing: 'New Bill',
    products: 'Products & Stock',
    history: 'Bill History',
    reports: 'Reports',
    settings: 'Settings',
  };

  const DEFAULT_SETTINGS = {
    shopName: 'Greenleaf General Store',
    address: '42 Market Road, Indiranagar, Bengaluru - 560038',
    phone: '+91 98450 22190',
    email: 'billing@greenleafstore.in',
    gstin: '29ABCDE1234F1Z5',
    currency: '₹',
    gstPrefix: 'INV',
    nonGstPrefix: 'BILL',
    lowStockThreshold: 10,
    defaultPrintWidth: '80mm',
    autoMonthEndCsv: true,
    footerMessage: 'Thank you for shopping with us! Goods once sold will be exchanged within 7 days with bill.',
  };

  /* ========================================================================
     2. REUSABLE JSON STORAGE LAYER (localStorage with validation & recovery)
     ======================================================================== */
  const StorageService = {
    corruptedKeys: [],

    isValidArray(data) {
      return Array.isArray(data);
    },

    isValidObject(data) {
      return Boolean(data) && typeof data === 'object' && !Array.isArray(data);
    },

    load(key, validator, fallback) {
      try {
        const raw = window.localStorage.getItem(key);
        if (raw === null) {
          return this.clone(fallback);
        }
        const parsed = JSON.parse(raw);
        if (typeof validator === 'function' && !validator(parsed)) {
          this.corruptedKeys.push(key);
          return this.clone(fallback);
        }
        return parsed;
      } catch (_err) {
        this.corruptedKeys.push(key);
        return this.clone(fallback);
      }
    },

    save(key, data) {
      try {
        const serialized = JSON.stringify(data);
        window.localStorage.setItem(key, serialized);
        return true;
      } catch (err) {
        console.error('Failed to save to localStorage:', key, err);
        showToast('Could not save data. Browser storage may be full or disabled.', 'error');
        return false;
      }
    },

    clone(obj) {
      return JSON.parse(JSON.stringify(obj));
    },

    getStorageSizeKB() {
      let totalBytes = 0;
      Object.values(STORAGE_KEYS).forEach((key) => {
        const val = window.localStorage.getItem(key);
        if (val) {
          totalBytes += (key.length + val.length) * 2;
        }
      });
      return (totalBytes / 1024).toFixed(1);
    },

    validateBackupPayload(payload) {
      if (!this.isValidObject(payload)) {
        return { valid: false, error: 'Backup file must contain a JSON object.' };
      }

      const data = this.isValidObject(payload.data) ? payload.data : payload;
      const requiredArrays = [
        ['products', 'retail_products'],
        ['bills', 'retail_bills'],
        ['customers', 'retail_customers'],
        ['stockMovements', 'retail_stock_movements'],
      ];

      const normalized = {
        products: data.products || data[STORAGE_KEYS.PRODUCTS],
        bills: data.bills || data[STORAGE_KEYS.BILLS],
        customers: data.customers || data[STORAGE_KEYS.CUSTOMERS],
        stockMovements: data.stockMovements || data[STORAGE_KEYS.MOVEMENTS],
        settings: data.settings || data[STORAGE_KEYS.SETTINGS],
      };

      for (let i = 0; i < requiredArrays.length; i++) {
        const [prop] = requiredArrays[i];
        if (!Array.isArray(normalized[prop])) {
          return { valid: false, error: `Missing or invalid "${prop}" array in backup file.` };
        }
      }

      if (!this.isValidObject(normalized.settings)) {
        return { valid: false, error: 'Missing or invalid "settings" object in backup file.' };
      }

      // Validate core product record shape
      for (let i = 0; i < normalized.products.length; i++) {
        const p = normalized.products[i];
        if (!p || typeof p.id !== 'string' || typeof p.name !== 'string' || typeof p.code !== 'string' || typeof p.price !== 'number') {
          return { valid: false, error: `Invalid product record at index ${i}.` };
        }
      }

      // Validate core bill record shape
      for (let i = 0; i < normalized.bills.length; i++) {
        const b = normalized.bills[i];
        if (!b || typeof b.id !== 'string' || typeof b.billNumber !== 'string' || !Array.isArray(b.items)) {
          return { valid: false, error: `Invalid bill record at index ${i}.` };
        }
      }

      return {
        valid: true,
        normalized: {
          products: normalized.products,
          bills: normalized.bills,
          customers: normalized.customers,
          stockMovements: normalized.stockMovements,
          settings: Object.assign({}, DEFAULT_SETTINGS, normalized.settings),
        },
      };
    },
  };

  /* ========================================================================
     3. APPLICATION STATE
     ======================================================================== */
  const state = {
    activeView: 'dashboard',
    products: [],
    bills: [],
    customers: [],
    settings: Object.assign({}, DEFAULT_SETTINGS),
    stockMovements: [],
    monthlyCsvArchive: {},

    // Active POS Bill Draft
    billDraft: {
      billType: 'GST', // 'GST' | 'NON_GST'
      items: [], // { productId, code, name, qty, price, discountPct, gstRate }
      extraDiscount: 0,
      paymentMethod: 'Cash',
      paymentRef: '',
      amountPaid: '',
      manualPaidEdited: false,
    },

    // UI State
    searchDropdownIndex: -1,
    activeProductSubtab: 'inventory',
    activeReportTab: 'daily',
    currentReceiptBillId: null,
    currentReceiptWidth: '80mm',
    currentBarcodeProductId: null,
    html5QrScanner: null,
    scannerRunning: false,
    confirmCallback: null,
  };

  /* ========================================================================
     4. UTILITIES (Formatting, Dates, Math, Escaping, IDs)
     ======================================================================== */
  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function round2(num) {
    return Math.round((Number(num) + Number.EPSILON) * 100) / 100;
  }

  function formatMoney(amount) {
    const val = Number(amount) || 0;
    const sym = state.settings.currency || '₹';
    const sign = val < 0 ? '-' : '';
    return `${sign}${sym}${Math.abs(val).toFixed(2)}`;
  }

  function generateId(prefix) {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function toLocalDateKey(dateObj) {
    const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function toLocalMonthKey(dateObj) {
    const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    return `${y}-${m}`;
  }

  function formatDateTime(isoStr) {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '--';
    return d.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  }

  function formatDateShort(dateKey) {
    const parts = String(dateKey).split('-');
    if (parts.length !== 3) return dateKey;
    const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  function formatMonthLabel(monthKey) {
    const parts = String(monthKey).split('-');
    if (parts.length !== 2) return monthKey;
    const d = new Date(Number(parts[0]), Number(parts[1]) - 1, 1);
    return d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
  }

  function getLowThreshold(product) {
    const prodThreshold = Number(product.lowStockThreshold);
    if (prodThreshold > 0) return prodThreshold;
    return Number(state.settings.lowStockThreshold) || 10;
  }

  function generateNextBillNumber(billType) {
    const year = new Date().getFullYear();
    const prefix = billType === 'GST'
      ? (state.settings.gstPrefix || 'INV').trim().toUpperCase()
      : (state.settings.nonGstPrefix || 'BILL').trim().toUpperCase();
    const pattern = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-${year}-(\\d+)$`);

    let maxSeq = 0;
    state.bills.forEach((b) => {
      const m = String(b.billNumber || '').match(pattern);
      if (m) {
        const n = parseInt(m[1], 10);
        if (n > maxSeq) maxSeq = n;
      }
    });

    return `${prefix}-${year}-${String(maxSeq + 1).padStart(4, '0')}`;
  }

  function buildBillQrPayload(bill) {
    const dateShort = toLocalDateKey(bill.createdAt);
    const shopShort = (state.settings.shopName || 'Shop').slice(0, 24);
    return `BILL|${bill.billNumber}|${dateShort}|${bill.billType}|${bill.grandTotal.toFixed(2)}|${bill.paymentMethod}|${bill.items.length}items|${shopShort}`;
  }

  /* ========================================================================
     4B. GS1 UPC-A (12-DIGIT) & UPC-E (8-DIGIT) BARCODE ENGINE
     ======================================================================== */
  const UpcBarcode = {
    L_CODES: [
      '0001101', '0011001', '0010011', '0111101', '0100011',
      '0110001', '0101111', '0111011', '0110111', '0001011',
    ],
    G_CODES: [
      '0100111', '0110011', '0011011', '0100001', '0011101',
      '0111001', '0000101', '0010001', '0001001', '0010111',
    ],
    R_CODES: [
      '1110010', '1100110', '1101100', '1000010', '1011100',
      '1001110', '1010000', '1000100', '1001000', '1110100',
    ],
    UPCE_PARITY_NS0: [
      'EEEOOO', 'EEOEOO', 'EEOOEO', 'EEOOOE', 'EOEEOO',
      'EOOEEO', 'EOOOEE', 'EOEOEO', 'EOEOOE', 'EOOEOE',
    ],
    UPCE_PARITY_NS1: [
      'OOOEEE', 'OOEOEE', 'OOEEOE', 'OOEEEO', 'OEOOEE',
      'OEEOOE', 'OEEEOO', 'OEOEOE', 'OEOEEO', 'OEEOEO',
    ],

    computeCheckDigit(digits11) {
      let odd = 0;
      let even = 0;
      for (let i = 0; i < 11; i++) {
        const d = Number(digits11[i]);
        if (i % 2 === 0) odd += d;
        else even += d;
      }
      return String((10 - ((odd * 3 + even) % 10)) % 10);
    },

    expandUpcEToUpcA11(digits7) {
      const ns = digits7[0];
      const d1 = digits7[1];
      const d2 = digits7[2];
      const d3 = digits7[3];
      const d4 = digits7[4];
      const d5 = digits7[5];
      const d6 = digits7[6];
      if (d6 === '0' || d6 === '1' || d6 === '2') {
        return `${ns}${d1}${d2}${d6}0000${d3}${d4}${d5}`;
      }
      if (d6 === '3') {
        return `${ns}${d1}${d2}${d3}00000${d4}${d5}`;
      }
      if (d6 === '4') {
        return `${ns}${d1}${d2}${d3}${d4}00000${d5}`;
      }
      return `${ns}${d1}${d2}${d3}${d4}${d5}0000${d6}`;
    },

    expandUpcEToUpcA(upce8) {
      const clean = String(upce8 || '').replace(/\D/g, '');
      if (!/^[01]\d{7}$/.test(clean)) return null;
      const body11 = this.expandUpcEToUpcA11(clean.slice(0, 7));
      return body11 + this.computeCheckDigit(body11);
    },

    makeUpcA(digits11) {
      const clean = String(digits11 || '').replace(/\D/g, '').padStart(11, '0').slice(0, 11);
      return clean + this.computeCheckDigit(clean);
    },

    makeUpcE(digits7) {
      let clean = String(digits7 || '').replace(/\D/g, '').padStart(7, '0').slice(0, 7);
      if (clean[0] !== '0' && clean[0] !== '1') {
        clean = '0' + clean.slice(1);
      }
      const body11 = this.expandUpcEToUpcA11(clean);
      return clean + this.computeCheckDigit(body11);
    },

    detectFormat(code) {
      const clean = String(code || '').replace(/\D/g, '');
      if (/^[01]\d{7}$/.test(clean)) {
        const expected = this.makeUpcE(clean.slice(0, 7));
        if (expected === clean) return 'UPC-E';
      }
      if (/^\d{12}$/.test(clean)) {
        const expected = this.makeUpcA(clean.slice(0, 11));
        if (expected === clean) return 'UPC-A';
      }
      return null;
    },

    validateAndNormalize(rawCode, preferredType = 'UPC-A') {
      const digits = String(rawCode || '').replace(/\D/g, '');
      if (preferredType === 'UPC-E') {
        if (/^[01]\d{6}$/.test(digits)) {
          return { valid: true, type: 'UPC-E', code: this.makeUpcE(digits), autoCompleted: true };
        }
        if (/^[01]\d{7}$/.test(digits)) {
          const expected = this.makeUpcE(digits.slice(0, 7));
          if (digits !== expected) {
            return { valid: false, error: `Invalid UPC-E check digit. Expected "${expected}".` };
          }
          return { valid: true, type: 'UPC-E', code: digits, autoCompleted: false };
        }
        return { valid: false, error: 'UPC-E must be 8 digits starting with 0 or 1 (or enter 7 digits to auto-calculate check digit).' };
      }

      // Default: UPC-A
      if (/^\d{11}$/.test(digits)) {
        return { valid: true, type: 'UPC-A', code: this.makeUpcA(digits), autoCompleted: true };
      }
      if (/^\d{12}$/.test(digits)) {
        const expected = this.makeUpcA(digits.slice(0, 11));
        if (digits !== expected) {
          return { valid: false, error: `Invalid UPC-A check digit. Expected "${expected}".` };
        }
        return { valid: true, type: 'UPC-A', code: digits, autoCompleted: false };
      }
      return { valid: false, error: 'UPC-A must be 12 digits (or enter 11 digits to auto-calculate the check digit).' };
    },

    generateUnique(type, existingCodes, seedOffset = 1) {
      const used = new Set((existingCodes || []).map((c) => String(c || '').trim()));
      let seq = Math.max(1, seedOffset);
      while (seq < 999999) {
        const candidate =
          type === 'UPC-E'
            ? this.makeUpcE(`0${String(120000 + seq).slice(-6)}`)
            : this.makeUpcA(`049000${String(10000 + seq).slice(-5)}`);
        if (!used.has(candidate)) return candidate;
        seq += 1;
      }
      return type === 'UPC-E' ? this.makeUpcE('0123456') : this.makeUpcA('04900000001');
    },

    encode(code, preferredType) {
      const detected = this.detectFormat(code);
      const type = detected || (preferredType === 'UPC-E' ? 'UPC-E' : 'UPC-A');
      const normalized =
        detected
          ? String(code).replace(/\D/g, '')
          : type === 'UPC-E'
            ? this.makeUpcE(String(code || '0123456').replace(/\D/g, '') || '0123456')
            : this.makeUpcA(String(code || '04900010001').replace(/\D/g, '') || '04900010001');

      if (type === 'UPC-E') {
        const ns = normalized[0];
        const body6 = normalized.slice(1, 7);
        const check = Number(normalized[7]);
        const parity = ns === '1' ? this.UPCE_PARITY_NS1[check] : this.UPCE_PARITY_NS0[check];

        let bits = '101'; // start guard (tall: 0..2)
        for (let i = 0; i < 6; i++) {
          const d = Number(body6[i]);
          bits += parity[i] === 'E' ? this.G_CODES[d] : this.L_CODES[d];
        }
        bits += '010101'; // end guard (tall: 45..50)

        return {
          type: 'UPC-E',
          code: normalized,
          bits,
          quietLeft: 9,
          quietRight: 7,
          isTallIndex: (idx) => idx < 3 || idx >= 45,
        };
      }

      // UPC-A (95 modules)
      let bits = '101'; // 0..2
      for (let i = 0; i < 6; i++) {
        bits += this.L_CODES[Number(normalized[i])]; // 3..44
      }
      bits += '01010'; // 45..49
      for (let i = 6; i < 12; i++) {
        bits += this.R_CODES[Number(normalized[i])]; // 50..91
      }
      bits += '101'; // 92..94

      return {
        type: 'UPC-A',
        code: normalized,
        bits,
        quietLeft: 9,
        quietRight: 9,
        isTallIndex: (idx) => idx < 10 || (idx >= 45 && idx < 50) || idx >= 85,
      };
    },

    createSvgString(code, preferredType, options = {}) {
      const enc = this.encode(code, preferredType);
      const moduleW = options.moduleWidth || 2;
      const barH = options.barHeight || 62;
      const guardExt = options.guardExtension || 8;
      const padTop = 6;
      const fontSize = options.fontSize || 12;
      const textH = fontSize + 6;
      const totalModules = enc.quietLeft + enc.bits.length + enc.quietRight;
      const width = totalModules * moduleW;
      const height = padTop + barH + textH;

      let rects = `<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff" />`;
      for (let i = 0; i < enc.bits.length; i++) {
        if (enc.bits[i] === '1') {
          const x = (enc.quietLeft + i) * moduleW;
          const h = enc.isTallIndex(i) ? barH + guardExt : barH;
          rects += `<rect x="${x}" y="${padTop}" width="${moduleW}" height="${h}" fill="#000000" />`;
        }
      }

      const textY = padTop + barH + fontSize + 2;
      let labels = '';
      if (enc.type === 'UPC-E') {
        const leftX = (enc.quietLeft - 4.5) * moduleW;
        const midX = (enc.quietLeft + 3 + 21) * moduleW;
        const rightX = (enc.quietLeft + 51 + 3.5) * moduleW;
        labels = `
          <text x="${leftX}" y="${textY}" text-anchor="middle" font-family="'IBM Plex Mono', monospace" font-size="${fontSize - 1}" fill="#000000">${enc.code[0]}</text>
          <text x="${midX}" y="${textY}" text-anchor="middle" font-family="'IBM Plex Mono', monospace" font-size="${fontSize}" letter-spacing="1.2" fill="#000000">${enc.code.slice(1, 7)}</text>
          <text x="${rightX}" y="${textY}" text-anchor="middle" font-family="'IBM Plex Mono', monospace" font-size="${fontSize - 1}" fill="#000000">${enc.code[7]}</text>
        `;
      } else {
        const nsX = (enc.quietLeft - 4.5) * moduleW;
        const leftGroupX = (enc.quietLeft + 10 + 17.5) * moduleW;
        const rightGroupX = (enc.quietLeft + 50 + 17.5) * moduleW;
        const checkX = (enc.quietLeft + 95 + 4.5) * moduleW;
        labels = `
          <text x="${nsX}" y="${textY}" text-anchor="middle" font-family="'IBM Plex Mono', monospace" font-size="${fontSize - 1}" fill="#000000">${enc.code[0]}</text>
          <text x="${leftGroupX}" y="${textY}" text-anchor="middle" font-family="'IBM Plex Mono', monospace" font-size="${fontSize}" letter-spacing="1" fill="#000000">${enc.code.slice(1, 6)}</text>
          <text x="${rightGroupX}" y="${textY}" text-anchor="middle" font-family="'IBM Plex Mono', monospace" font-size="${fontSize}" letter-spacing="1" fill="#000000">${enc.code.slice(6, 11)}</text>
          <text x="${checkX}" y="${textY}" text-anchor="middle" font-family="'IBM Plex Mono', monospace" font-size="${fontSize - 1}" fill="#000000">${enc.code[11]}</text>
        `;
      }

      return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" shape-rendering="crispEdges" role="img" aria-label="${enc.type} barcode ${enc.code}">${rects}${labels}</svg>`;
    },

    drawOnCanvas(ctx, code, preferredType, x, y, boxWidth, barHeight) {
      const enc = this.encode(code, preferredType);
      const totalModules = enc.quietLeft + enc.bits.length + enc.quietRight;
      const moduleW = Math.max(1.5, Math.floor((boxWidth / totalModules) * 10) / 10);
      const actualW = totalModules * moduleW;
      const startX = x + (boxWidth - actualW) / 2;
      const guardExt = Math.round(barHeight * 0.13);

      ctx.fillStyle = '#000000';
      for (let i = 0; i < enc.bits.length; i++) {
        if (enc.bits[i] === '1') {
          const bx = startX + (enc.quietLeft + i) * moduleW;
          const bh = enc.isTallIndex(i) ? barHeight + guardExt : barHeight;
          ctx.fillRect(bx, y, Math.ceil(moduleW), bh);
        }
      }

      const fontSize = Math.max(11, Math.round(moduleW * 6));
      const textY = y + barHeight + fontSize + 3;
      ctx.font = `600 ${fontSize}px "IBM Plex Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.fillStyle = '#000000';

      if (enc.type === 'UPC-E') {
        ctx.fillText(enc.code[0], startX + (enc.quietLeft - 4.5) * moduleW, textY);
        ctx.fillText(enc.code.slice(1, 7), startX + (enc.quietLeft + 24) * moduleW, textY);
        ctx.fillText(enc.code[7], startX + (enc.quietLeft + 54.5) * moduleW, textY);
      } else {
        ctx.fillText(enc.code[0], startX + (enc.quietLeft - 4.5) * moduleW, textY);
        ctx.fillText(enc.code.slice(1, 6), startX + (enc.quietLeft + 27.5) * moduleW, textY);
        ctx.fillText(enc.code.slice(6, 11), startX + (enc.quietLeft + 67.5) * moduleW, textY);
        ctx.fillText(enc.code[11], startX + (enc.quietLeft + 99.5) * moduleW, textY);
      }
    },
  };

  /* ========================================================================
     5. SAMPLE DATA GENERATOR (For Immediate Local Testing)
     ======================================================================== */
  function createSampleDataset() {
    const now = new Date();
    const year = now.getFullYear();
    const todayIso1 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 10, 15).toISOString();
    const todayIso2 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 13, 40).toISOString();
    const twoDaysAgo = new Date(now.getTime() - 2 * 86400000);
    twoDaysAgo.setHours(16, 20, 0, 0);
    const fiveDaysAgo = new Date(now.getTime() - 5 * 86400000);
    fiveDaysAgo.setHours(11, 5, 0, 0);

    const products = [
      { id: 'prod_1', barcodeType: 'UPC-A', code: UpcBarcode.makeUpcA('04900010001'), name: 'Basmati Rice Premium 1kg', category: 'Groceries', price: 145, gstRate: 5, stock: 34, lowStockThreshold: 10 },
      { id: 'prod_2', barcodeType: 'UPC-A', code: UpcBarcode.makeUpcA('04900010002'), name: 'Cold-Pressed Groundnut Oil 1L', category: 'Groceries', price: 240, gstRate: 5, stock: 18, lowStockThreshold: 8 },
      { id: 'prod_3', barcodeType: 'UPC-A', code: UpcBarcode.makeUpcA('04900010003'), name: 'Assam Leaf Tea 500g', category: 'Beverages', price: 215, gstRate: 5, stock: 6, lowStockThreshold: 10 },
      { id: 'prod_4', barcodeType: 'UPC-A', code: UpcBarcode.makeUpcA('04900010004'), name: 'Filter Coffee Roast 250g', category: 'Beverages', price: 185, gstRate: 12, stock: 22, lowStockThreshold: 8 },
      { id: 'prod_5', barcodeType: 'UPC-E', code: UpcBarcode.makeUpcE('0120005'), name: 'Fresh Farm Milk 1L', category: 'Dairy', price: 62, gstRate: 0, stock: 28, lowStockThreshold: 12 },
      { id: 'prod_6', barcodeType: 'UPC-E', code: UpcBarcode.makeUpcE('0120006'), name: 'Salted Table Butter 100g', category: 'Dairy', price: 58, gstRate: 12, stock: 5, lowStockThreshold: 10 },
      { id: 'prod_7', barcodeType: 'UPC-A', code: UpcBarcode.makeUpcA('04900010007'), name: 'Roasted Almond Pack 200g', category: 'Snacks', price: 260, gstRate: 12, stock: 15, lowStockThreshold: 6 },
      { id: 'prod_8', barcodeType: 'UPC-E', code: UpcBarcode.makeUpcE('0120008'), name: 'Multigrain Digestive Biscuits', category: 'Snacks', price: 45, gstRate: 18, stock: 42, lowStockThreshold: 15 },
      { id: 'prod_9', barcodeType: 'UPC-A', code: UpcBarcode.makeUpcA('04900010009'), name: 'Herbal Neem Bath Soap (3 Pack)', category: 'Personal Care', price: 120, gstRate: 18, stock: 0, lowStockThreshold: 8 },
      { id: 'prod_10', barcodeType: 'UPC-A', code: UpcBarcode.makeUpcA('04900010010'), name: 'Dishwash Liquid Lemon 500ml', category: 'Household', price: 115, gstRate: 18, stock: 19, lowStockThreshold: 8 },
      { id: 'prod_11', barcodeType: 'UPC-A', code: UpcBarcode.makeUpcA('04900010011'), name: 'A4 Spiral Notebook 200 Pages', category: 'Stationery', price: 85, gstRate: 12, stock: 24, lowStockThreshold: 10 },
      { id: 'prod_12', barcodeType: 'UPC-E', code: UpcBarcode.makeUpcE('0120012'), name: 'Gel Pen Blue (Box of 5)', category: 'Stationery', price: 60, gstRate: 18, stock: 7, lowStockThreshold: 10 },
    ];

    const customers = [
      { id: 'cust_1', name: 'Aarav Sharma', phone: '9845011223', lastVisit: todayIso1 },
      { id: 'cust_2', name: 'Priya Nair', phone: '9880144556', lastVisit: todayIso2 },
      { id: 'cust_3', name: 'Rohan Verma', phone: '9740299881', lastVisit: twoDaysAgo.toISOString() },
      { id: 'cust_4', name: 'Meera Iyer', phone: '9900233445', lastVisit: fiveDaysAgo.toISOString() },
    ];

    const upcById = Object.fromEntries(products.map((p) => [p.id, p.code]));

    const bills = [
      {
        id: 'bill_sample_1',
        billNumber: `INV-${year}-0001`,
        billType: 'GST',
        createdAt: todayIso1,
        customerName: 'Aarav Sharma',
        customerPhone: '9845011223',
        items: [
          { productId: 'prod_1', code: upcById.prod_1, name: 'Basmati Rice Premium 1kg', qty: 2, price: 145, discountPct: 0, gstRate: 5, lineSubtotal: 290, lineDiscount: 0, lineTaxable: 290, lineTax: 14.5, lineTotal: 304.5 },
          { productId: 'prod_3', code: upcById.prod_3, name: 'Assam Leaf Tea 500g', qty: 1, price: 215, discountPct: 5, gstRate: 5, lineSubtotal: 215, lineDiscount: 10.75, lineTaxable: 204.25, lineTax: 10.21, lineTotal: 214.46 },
          { productId: 'prod_10', code: upcById.prod_10, name: 'Dishwash Liquid Lemon 500ml', qty: 1, price: 115, discountPct: 0, gstRate: 18, lineSubtotal: 115, lineDiscount: 0, lineTaxable: 115, lineTax: 20.7, lineTotal: 135.7 },
        ],
        subtotal: 620,
        itemDiscountTotal: 10.75,
        extraDiscount: 0,
        totalDiscount: 10.75,
        taxableTotal: 609.25,
        gstTotal: 45.41,
        cgst: 22.71,
        sgst: 22.7,
        roundOff: 0.34,
        grandTotal: 655,
        paymentMethod: 'UPI',
        paymentRef: 'UPI/4328910291',
        amountPaid: 655,
        balanceDue: 0,
        changeDue: 0,
        status: 'COMPLETED',
        cancelledAt: null,
        cancelReason: '',
        qrData: `BILL|INV-${year}-0001|${toLocalDateKey(todayIso1)}|GST|655.00|UPI|3items|Greenleaf General Store`,
      },
      {
        id: 'bill_sample_2',
        billNumber: `BILL-${year}-0001`,
        billType: 'NON_GST',
        createdAt: todayIso2,
        customerName: 'Priya Nair',
        customerPhone: '9880144556',
        items: [
          { productId: 'prod_5', code: upcById.prod_5, name: 'Fresh Farm Milk 1L', qty: 2, price: 62, discountPct: 0, gstRate: 0, lineSubtotal: 124, lineDiscount: 0, lineTaxable: 124, lineTax: 0, lineTotal: 124 },
          { productId: 'prod_8', code: upcById.prod_8, name: 'Multigrain Digestive Biscuits', qty: 3, price: 45, discountPct: 0, gstRate: 0, lineSubtotal: 135, lineDiscount: 0, lineTaxable: 135, lineTax: 0, lineTotal: 135 },
        ],
        subtotal: 259,
        itemDiscountTotal: 0,
        extraDiscount: 9,
        totalDiscount: 9,
        taxableTotal: 250,
        gstTotal: 0,
        cgst: 0,
        sgst: 0,
        roundOff: 0,
        grandTotal: 250,
        paymentMethod: 'Cash',
        paymentRef: '',
        amountPaid: 500,
        balanceDue: 0,
        changeDue: 250,
        status: 'COMPLETED',
        cancelledAt: null,
        cancelReason: '',
        qrData: `BILL|BILL-${year}-0001|${toLocalDateKey(todayIso2)}|NON_GST|250.00|Cash|2items|Greenleaf General Store`,
      },
      {
        id: 'bill_sample_3',
        billNumber: `INV-${year}-0002`,
        billType: 'GST',
        createdAt: twoDaysAgo.toISOString(),
        customerName: 'Rohan Verma',
        customerPhone: '9740299881',
        items: [
          { productId: 'prod_2', code: upcById.prod_2, name: 'Cold-Pressed Groundnut Oil 1L', qty: 2, price: 240, discountPct: 0, gstRate: 5, lineSubtotal: 480, lineDiscount: 0, lineTaxable: 480, lineTax: 24, lineTotal: 504 },
          { productId: 'prod_7', code: upcById.prod_7, name: 'Roasted Almond Pack 200g', qty: 2, price: 260, discountPct: 5, gstRate: 12, lineSubtotal: 520, lineDiscount: 26, lineTaxable: 494, lineTax: 59.28, lineTotal: 553.28 },
        ],
        subtotal: 1000,
        itemDiscountTotal: 26,
        extraDiscount: 0,
        totalDiscount: 26,
        taxableTotal: 974,
        gstTotal: 83.28,
        cgst: 41.64,
        sgst: 41.64,
        roundOff: -0.28,
        grandTotal: 1057,
        paymentMethod: 'Card',
        paymentRef: 'VISA *4821',
        amountPaid: 1057,
        balanceDue: 0,
        changeDue: 0,
        status: 'COMPLETED',
        cancelledAt: null,
        cancelReason: '',
        qrData: `BILL|INV-${year}-0002|${toLocalDateKey(twoDaysAgo)}|GST|1057.00|Card|2items|Greenleaf General Store`,
      },
      {
        id: 'bill_sample_4',
        billNumber: `INV-${year}-0003`,
        billType: 'GST',
        createdAt: fiveDaysAgo.toISOString(),
        customerName: 'Meera Iyer',
        customerPhone: '9900233445',
        items: [
          { productId: 'prod_11', code: upcById.prod_11, name: 'A4 Spiral Notebook 200 Pages', qty: 2, price: 85, discountPct: 0, gstRate: 12, lineSubtotal: 170, lineDiscount: 0, lineTaxable: 170, lineTax: 20.4, lineTotal: 190.4 },
        ],
        subtotal: 170,
        itemDiscountTotal: 0,
        extraDiscount: 0,
        totalDiscount: 0,
        taxableTotal: 170,
        gstTotal: 20.4,
        cgst: 10.2,
        sgst: 10.2,
        roundOff: -0.4,
        grandTotal: 190,
        paymentMethod: 'Cash',
        paymentRef: '',
        amountPaid: 190,
        balanceDue: 0,
        changeDue: 0,
        status: 'CANCELLED',
        cancelledAt: new Date(fiveDaysAgo.getTime() + 3600000).toISOString(),
        cancelReason: 'Duplicate invoice entry',
        qrData: `BILL|INV-${year}-0003|${toLocalDateKey(fiveDaysAgo)}|GST|190.00|Cash|1items|Greenleaf General Store`,
      },
    ];

    const stockMovements = [
      { id: 'mov_1', date: fiveDaysAgo.toISOString(), productId: 'prod_11', productName: 'A4 Spiral Notebook 200 Pages', productCode: upcById.prod_11, type: 'SALE', qtyChange: -2, newStock: 22, reference: `INV-${year}-0003` },
      { id: 'mov_2', date: new Date(fiveDaysAgo.getTime() + 3600000).toISOString(), productId: 'prod_11', productName: 'A4 Spiral Notebook 200 Pages', productCode: upcById.prod_11, type: 'CANCEL_RESTORE', qtyChange: 2, newStock: 24, reference: `Cancelled INV-${year}-0003` },
      { id: 'mov_3', date: twoDaysAgo.toISOString(), productId: 'prod_2', productName: 'Cold-Pressed Groundnut Oil 1L', productCode: upcById.prod_2, type: 'SALE', qtyChange: -2, newStock: 18, reference: `INV-${year}-0002` },
      { id: 'mov_4', date: twoDaysAgo.toISOString(), productId: 'prod_7', productName: 'Roasted Almond Pack 200g', productCode: upcById.prod_7, type: 'SALE', qtyChange: -2, newStock: 15, reference: `INV-${year}-0002` },
      { id: 'mov_5', date: todayIso1, productId: 'prod_1', productName: 'Basmati Rice Premium 1kg', productCode: upcById.prod_1, type: 'SALE', qtyChange: -2, newStock: 34, reference: `INV-${year}-0001` },
      { id: 'mov_6', date: todayIso1, productId: 'prod_3', productName: 'Assam Leaf Tea 500g', productCode: upcById.prod_3, type: 'SALE', qtyChange: -1, newStock: 6, reference: `INV-${year}-0001` },
      { id: 'mov_7', date: todayIso2, productId: 'prod_5', productName: 'Fresh Farm Milk 1L', productCode: upcById.prod_5, type: 'SALE', qtyChange: -2, newStock: 28, reference: `BILL-${year}-0001` },
    ];

    return {
      products,
      bills,
      customers,
      stockMovements,
      settings: StorageService.clone(DEFAULT_SETTINGS),
    };
  }

  function loadAllState() {
    StorageService.corruptedKeys = [];
    const hasAnyKey = Object.values(STORAGE_KEYS).some((k) => window.localStorage.getItem(k) !== null);

    if (!hasAnyKey) {
      const sample = createSampleDataset();
      state.products = sample.products;
      state.bills = sample.bills;
      state.customers = sample.customers;
      state.stockMovements = sample.stockMovements;
      state.settings = sample.settings;
      persistAllState();
      return;
    }

    state.products = StorageService.load(STORAGE_KEYS.PRODUCTS, StorageService.isValidArray, []);
    state.bills = StorageService.load(STORAGE_KEYS.BILLS, StorageService.isValidArray, []);
    state.customers = StorageService.load(STORAGE_KEYS.CUSTOMERS, StorageService.isValidArray, []);
    state.stockMovements = StorageService.load(STORAGE_KEYS.MOVEMENTS, StorageService.isValidArray, []);
    state.monthlyCsvArchive = StorageService.load(STORAGE_KEYS.MONTHLY_CSV, StorageService.isValidObject, {});
    const loadedSettings = StorageService.load(STORAGE_KEYS.SETTINGS, StorageService.isValidObject, DEFAULT_SETTINGS);
    state.settings = Object.assign({}, DEFAULT_SETTINGS, loadedSettings);

    const migrated = ensureProductsHaveUpcCodes();

    if (StorageService.corruptedKeys.length > 0) {
      showToast(
        `Recovered from corrupted storage in: ${StorageService.corruptedKeys.join(', ')}. Consider importing a backup.`,
        'warning'
      );
      persistAllState();
    } else if (migrated) {
      persistAllState();
    } else {
      syncMonthlyDailyCsvArchive();
    }
  }

  function ensureProductsHaveUpcCodes() {
    let changed = false;
    const usedCodes = [];
    state.products.forEach((p, idx) => {
      const detected = UpcBarcode.detectFormat(p.code);
      if (detected) {
        if (p.barcodeType !== detected) {
          p.barcodeType = detected;
          changed = true;
        }
        usedCodes.push(p.code);
      } else {
        // Automatically upgrade legacy non-UPC codes (e.g. SKU-1001) to valid GS1 UPC-A / UPC-E
        const targetType = idx % 3 === 2 ? 'UPC-E' : 'UPC-A';
        const nextUpc = UpcBarcode.generateUnique(targetType, usedCodes, idx + 1);
        p.barcodeType = targetType;
        p.code = nextUpc;
        usedCodes.push(nextUpc);
        changed = true;
      }
    });
    return changed;
  }

  function persistAllState() {
    StorageService.save(STORAGE_KEYS.PRODUCTS, state.products);
    StorageService.save(STORAGE_KEYS.BILLS, state.bills);
    StorageService.save(STORAGE_KEYS.CUSTOMERS, state.customers);
    StorageService.save(STORAGE_KEYS.SETTINGS, state.settings);
    StorageService.save(STORAGE_KEYS.MOVEMENTS, state.stockMovements);
    syncMonthlyDailyCsvArchive();
  }

  /* ========================================================================
     6. TOASTS & CUSTOM CONFIRMATION MODAL
     ======================================================================== */
  function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    container.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 180ms ease';
      setTimeout(() => toast.remove(), 200);
    }, 3600);
  }

  function showConfirmModal({ title, message, confirmLabel = 'Confirm', danger = true, showReason = false, reasonPlaceholder = '', onConfirm }) {
    document.getElementById('confirm-modal-title').textContent = title;
    document.getElementById('confirm-modal-message').textContent = message;

    const okBtn = document.getElementById('confirm-ok-btn');
    okBtn.textContent = confirmLabel;
    okBtn.className = danger ? 'btn btn-danger' : 'btn btn-primary';

    const reasonWrap = document.getElementById('confirm-reason-wrap');
    const reasonInput = document.getElementById('confirm-reason-input');
    reasonInput.value = '';
    if (showReason) {
      reasonWrap.classList.remove('hidden');
      reasonInput.placeholder = reasonPlaceholder || 'Optional reason';
    } else {
      reasonWrap.classList.add('hidden');
    }

    state.confirmCallback = onConfirm;
    openModal('confirm-modal');
  }

  function openModal(modalId) {
    const el = document.getElementById(modalId);
    if (el) el.classList.remove('hidden');
  }

  function closeModal(modalId) {
    const el = document.getElementById(modalId);
    if (el) el.classList.add('hidden');
  }

  /* ========================================================================
     7. NAVIGATION & LIVE CLOCK
     ======================================================================== */
  function switchView(viewName) {
    if (!VIEW_TITLES[viewName]) return;
    state.activeView = viewName;

    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });

    document.querySelectorAll('.view').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${viewName}`);
    });

    document.getElementById('topbar-title').textContent = VIEW_TITLES[viewName];

    // Close mobile sidebar if open
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('sidebar-backdrop').classList.add('hidden');

    renderActiveView();
  }

  function renderActiveView() {
    document.getElementById('sidebar-shop-name').textContent = state.settings.shopName || 'LedgerPoint';

    switch (state.activeView) {
      case 'dashboard':
        renderDashboard();
        break;
      case 'billing':
        renderBillingView();
        break;
      case 'products':
        renderProductsView();
        break;
      case 'history':
        renderHistoryView();
        break;
      case 'reports':
        renderReportsView();
        break;
      case 'settings':
        renderSettingsView();
        break;
    }
  }

  function updateClocks() {
    const now = new Date();
    const formatted = now.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
    const sidebarClock = document.getElementById('sidebar-clock');
    if (sidebarClock) sidebarClock.textContent = formatted;
    const billDt = document.getElementById('bill-datetime-display');
    if (billDt) billDt.textContent = formatted;
  }

  /* ========================================================================
     8. DASHBOARD VIEW
     ======================================================================== */
  function renderDashboard() {
    const todayKey = toLocalDateKey(new Date());
    const activeBills = state.bills.filter((b) => b.status === 'COMPLETED');
    const cancelledBills = state.bills.filter((b) => b.status === 'CANCELLED');
    const todayBills = activeBills.filter((b) => toLocalDateKey(b.createdAt) === todayKey);

    const todaySales = todayBills.reduce((acc, b) => acc + (Number(b.grandTotal) || 0), 0);
    const totalUnits = state.products.reduce((acc, p) => acc + (Number(p.stock) || 0), 0);
    const lowStockProducts = state.products.filter((p) => Number(p.stock) <= getLowThreshold(p));
    const outOfStockCount = state.products.filter((p) => Number(p.stock) <= 0).length;

    document.getElementById('kpi-today-sales').textContent = formatMoney(todaySales);
    document.getElementById('kpi-today-bills').textContent = `${todayBills.length} bill${todayBills.length === 1 ? '' : 's'} completed today`;
    document.getElementById('kpi-total-bills').textContent = String(activeBills.length);
    document.getElementById('kpi-cancelled-bills').textContent = `${cancelledBills.length} cancelled`;
    document.getElementById('kpi-total-products').textContent = String(state.products.length);
    document.getElementById('kpi-total-units').textContent = `${totalUnits} units in inventory`;
    document.getElementById('kpi-low-stock').textContent = String(lowStockProducts.length);
    document.getElementById('kpi-out-stock').textContent = `${outOfStockCount} out of stock`;

    // Recent Bills Table (latest 6)
    const recentTbody = document.getElementById('dash-recent-bills-body');
    const sortedBills = [...state.bills].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 6);

    if (sortedBills.length === 0) {
      recentTbody.innerHTML = `<tr><td colspan="7"><div class="empty-state"><div class="empty-state-title">No bills recorded yet</div>Create your first bill from the New Bill screen.</div></td></tr>`;
    } else {
      recentTbody.innerHTML = sortedBills
        .map((b) => {
          const statusClass = b.status === 'CANCELLED' ? 'status-danger' : 'status-ok';
          const statusLabel = b.status === 'CANCELLED' ? 'Cancelled' : 'Completed';
          return `
            <tr>
              <td class="mono item-primary">${escapeHtml(b.billNumber)}</td>
              <td class="mono text-muted">${escapeHtml(formatDateTime(b.createdAt))}</td>
              <td>${escapeHtml(b.customerName || 'Walk-in Customer')}</td>
              <td>${escapeHtml(b.paymentMethod)}</td>
              <td class="num mono">${escapeHtml(formatMoney(b.grandTotal))}</td>
              <td><span class="status-text ${statusClass}">${statusLabel}</span></td>
              <td class="actions-col">
                <button type="button" class="table-action-link" data-action="view-receipt" data-id="${escapeHtml(b.id)}">Receipt</button>
              </td>
            </tr>
          `;
        })
        .join('');
    }

    // Low-Stock Watchlist Table
    const lowTbody = document.getElementById('dash-low-stock-body');
    const sortedLow = [...lowStockProducts].sort((a, b) => a.stock - b.stock).slice(0, 8);

    if (sortedLow.length === 0) {
      lowTbody.innerHTML = `<tr><td colspan="3"><div class="empty-state"><div class="empty-state-title">All products well stocked</div>No items are below their reorder threshold.</div></td></tr>`;
    } else {
      lowTbody.innerHTML = sortedLow
        .map((p) => {
          const isOut = p.stock <= 0;
          const stockClass = isOut ? 'status-danger' : 'status-warn';
          return `
            <tr>
              <td>
                <div class="item-primary">${escapeHtml(p.name)}</div>
                <div class="item-sub mono">${escapeHtml(p.code)} · Alert &le; ${getLowThreshold(p)}</div>
              </td>
              <td class="num mono"><span class="status-text ${stockClass}">${p.stock} ${isOut ? '(Out)' : 'left'}</span></td>
              <td class="actions-col">
                <button type="button" class="table-action-link" data-action="quick-restock" data-id="${escapeHtml(p.id)}">Restock</button>
              </td>
            </tr>
          `;
        })
        .join('');
    }
  }

  /* ========================================================================
     9. NEW BILL (POS) VIEW & CALCULATIONS
     ======================================================================== */
  function calculateBillTotals() {
    const isGst = state.billDraft.billType === 'GST';
    let subtotal = 0;
    let itemDiscountTotal = 0;
    let rawTaxableBeforeExtra = 0;

    const computedItems = state.billDraft.items.map((item) => {
      const qty = Math.max(1, parseInt(item.qty, 10) || 1);
      const price = Math.max(0, Number(item.price) || 0);
      const discountPct = Math.min(100, Math.max(0, Number(item.discountPct) || 0));
      const gstRate = isGst ? Math.min(100, Math.max(0, Number(item.gstRate) || 0)) : 0;

      const lineSubtotal = round2(qty * price);
      const lineDiscount = round2((lineSubtotal * discountPct) / 100);
      const lineTaxable = round2(lineSubtotal - lineDiscount);

      subtotal += lineSubtotal;
      itemDiscountTotal += lineDiscount;
      rawTaxableBeforeExtra += lineTaxable;

      return {
        ...item,
        qty,
        price,
        discountPct,
        gstRate,
        lineSubtotal,
        lineDiscount,
        lineTaxable,
        lineTax: 0,
        lineTotal: lineTaxable,
      };
    });

    subtotal = round2(subtotal);
    itemDiscountTotal = round2(itemDiscountTotal);
    const extraDiscount = Math.min(rawTaxableBeforeExtra, Math.max(0, Number(state.billDraft.extraDiscount) || 0));
    const totalDiscount = round2(itemDiscountTotal + extraDiscount);

    // Distribute extra discount proportionally across taxable base so GST stays accurate
    let taxableTotal = 0;
    let gstTotal = 0;

    computedItems.forEach((item) => {
      const share = rawTaxableBeforeExtra > 0 ? item.lineTaxable / rawTaxableBeforeExtra : 0;
      const itemExtraDisc = round2(extraDiscount * share);
      const adjustedTaxable = Math.max(0, round2(item.lineTaxable - itemExtraDisc));
      const lineTax = isGst ? round2((adjustedTaxable * item.gstRate) / 100) : 0;
      item.lineTax = lineTax;
      item.lineTotal = round2(adjustedTaxable + lineTax);
      taxableTotal += adjustedTaxable;
      gstTotal += lineTax;
    });

    taxableTotal = round2(taxableTotal);
    gstTotal = round2(gstTotal);
    const cgst = isGst ? round2(gstTotal / 2) : 0;
    const sgst = isGst ? round2(gstTotal - cgst) : 0;

    const rawGrand = round2(taxableTotal + gstTotal);
    const roundedGrand = Math.round(rawGrand);
    const roundOff = round2(roundedGrand - rawGrand);
    const grandTotal = round2(rawGrand + roundOff);

    const amountPaidNum = state.billDraft.amountPaid === '' ? 0 : Math.max(0, Number(state.billDraft.amountPaid) || 0);
    const balanceDue = amountPaidNum < grandTotal ? round2(grandTotal - amountPaidNum) : 0;
    const changeDue = amountPaidNum > grandTotal ? round2(amountPaidNum - grandTotal) : 0;

    return {
      computedItems,
      subtotal,
      itemDiscountTotal,
      extraDiscount,
      totalDiscount,
      taxableTotal,
      gstTotal,
      cgst,
      sgst,
      roundOff,
      grandTotal,
      amountPaidNum,
      balanceDue,
      changeDue,
    };
  }

  function renderBillingView() {
    const viewEl = document.getElementById('view-billing');
    const isGst = state.billDraft.billType === 'GST';
    viewEl.classList.toggle('nongst-mode', !isGst);

    document.getElementById('bill-number-display').textContent = generateNextBillNumber(state.billDraft.billType);
    document.getElementById('mode-gst-btn').classList.toggle('active', isGst);
    document.getElementById('mode-nongst-btn').classList.toggle('active', !isGst);

    // Populate customer datalist
    const dl = document.getElementById('customer-datalist');
    dl.innerHTML = state.customers
      .map((c) => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.phone || '')}</option>`)
      .join('');

    // Payment method active state
    document.querySelectorAll('#payment-method-group .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.method === state.billDraft.paymentMethod);
    });
    const refField = document.getElementById('payment-ref-field');
    refField.classList.toggle('hidden', state.billDraft.paymentMethod === 'Cash');

    renderCartAndTotals();
  }

  function renderCartAndTotals() {
    const totals = calculateBillTotals();
    const tbody = document.getElementById('bill-cart-body');
    const isGst = state.billDraft.billType === 'GST';

    // Keep amountPaid auto-synced to grandTotal until cashier manually types a value
    const paidInput = document.getElementById('bill-amount-paid');
    if (!state.billDraft.manualPaidEdited) {
      state.billDraft.amountPaid = totals.grandTotal > 0 ? totals.grandTotal.toFixed(2) : '';
      paidInput.value = state.billDraft.amountPaid;
    }

    const refreshedTotals = calculateBillTotals();
    const totalUnits = refreshedTotals.computedItems.reduce((acc, it) => acc + it.qty, 0);
    document.getElementById('bill-items-summary-meta').textContent =
      `${refreshedTotals.computedItems.length} item${refreshedTotals.computedItems.length === 1 ? '' : 's'} · ${totalUnits} total unit${totalUnits === 1 ? '' : 's'}`;

    if (refreshedTotals.computedItems.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7">
            <div class="empty-state">
              <div class="empty-state-title">No items added to bill</div>
              Search a product above, enter a SKU code, or scan a QR code to start billing.
            </div>
          </td>
        </tr>
      `;
    } else {
      tbody.innerHTML = refreshedTotals.computedItems
        .map((item, idx) => {
          const prod = state.products.find((p) => p.id === item.productId);
          const avail = prod ? prod.stock : item.qty;
          const remaining = avail - item.qty;
          const lowWarn = prod && remaining <= getLowThreshold(prod)
            ? `<span class="status-warn"> · ${remaining} left after sale</span>`
            : `<span class="text-muted"> · Stock: ${avail}</span>`;

          return `
            <tr data-cart-idx="${idx}">
              <td>
                <div class="item-primary">${escapeHtml(item.name)}</div>
                <div class="item-sub mono">${escapeHtml(item.code)}${lowWarn}</div>
              </td>
              <td class="num">
                <div class="qty-stepper">
                  <button type="button" class="qty-btn" data-cart-action="dec" data-idx="${idx}" aria-label="Decrease quantity">-</button>
                  <input type="number" class="qty-input mono" data-cart-field="qty" data-idx="${idx}" min="1" max="${avail}" value="${item.qty}" />
                  <button type="button" class="qty-btn" data-cart-action="inc" data-idx="${idx}" aria-label="Increase quantity">+</button>
                </div>
              </td>
              <td class="num">
                <input type="number" class="cart-num-input mono" data-cart-field="price" data-idx="${idx}" min="0" step="0.01" value="${item.price}" />
              </td>
              <td class="num">
                <input type="number" class="cart-num-input cart-disc-input mono" data-cart-field="discountPct" data-idx="${idx}" min="0" max="100" step="0.5" value="${item.discountPct}" />
              </td>
              <td class="num gst-col">
                <input type="number" class="cart-num-input cart-gst-input mono" data-cart-field="gstRate" data-idx="${idx}" min="0" max="100" step="1" value="${isGst ? item.gstRate : 0}" />
              </td>
              <td class="num mono item-primary">${escapeHtml(formatMoney(item.lineTotal))}</td>
              <td class="actions-col">
                <button type="button" class="table-action-link danger" data-cart-action="remove" data-idx="${idx}" title="Remove item">&times;</button>
              </td>
            </tr>
          `;
        })
        .join('');
    }

    document.getElementById('sum-subtotal').textContent = formatMoney(refreshedTotals.subtotal);
    document.getElementById('sum-item-discount').textContent = `-${formatMoney(refreshedTotals.itemDiscountTotal)}`;
    document.getElementById('sum-taxable').textContent = formatMoney(refreshedTotals.taxableTotal);
    document.getElementById('sum-cgst').textContent = formatMoney(refreshedTotals.cgst);
    document.getElementById('sum-sgst').textContent = formatMoney(refreshedTotals.sgst);
    document.getElementById('sum-gst').textContent = formatMoney(refreshedTotals.gstTotal);
    document.getElementById('sum-roundoff').textContent = formatMoney(refreshedTotals.roundOff);
    document.getElementById('sum-grand-total').textContent = formatMoney(refreshedTotals.grandTotal);
    document.getElementById('sum-balance-due').textContent = formatMoney(refreshedTotals.balanceDue);
    document.getElementById('sum-change-due').textContent = formatMoney(refreshedTotals.changeDue);
  }

  function showLookupFeedback(msg, type = 'warning') {
    const el = document.getElementById('bill-lookup-feedback');
    if (!msg) {
      el.classList.add('hidden');
      return;
    }
    el.textContent = msg;
    el.className = `inline-feedback ${type}`;
  }

  function addProductToBill(product, qtyToAdd = 1) {
    showLookupFeedback('');
    document.getElementById('bill-checkout-error').classList.add('hidden');

    if (!product) {
      showLookupFeedback('Product not found. Check the product code or add it in Products & Stock.', 'error');
      return false;
    }

    if (product.stock <= 0) {
      showLookupFeedback(`"${product.name}" (${product.code}) is out of stock (0 available).`, 'error');
      return false;
    }

    const existing = state.billDraft.items.find((it) => it.productId === product.id);
    if (existing) {
      if (existing.qty + qtyToAdd > product.stock) {
        showLookupFeedback(
          `Insufficient stock for "${product.name}". Only ${product.stock} unit(s) available.`,
          'error'
        );
        return false;
      }
      existing.qty += qtyToAdd;
    } else {
      if (qtyToAdd > product.stock) {
        showLookupFeedback(
          `Insufficient stock for "${product.name}". Only ${product.stock} unit(s) available.`,
          'error'
        );
        return false;
      }
      state.billDraft.items.push({
        productId: product.id,
        code: product.code,
        name: product.name,
        qty: qtyToAdd,
        price: Number(product.price) || 0,
        discountPct: 0,
        gstRate: Number(product.gstRate) || 0,
      });
    }

    // Warn gently if stock is low
    const currentItem = state.billDraft.items.find((it) => it.productId === product.id);
    const remaining = product.stock - (currentItem ? currentItem.qty : 0);
    if (remaining <= getLowThreshold(product)) {
      showLookupFeedback(
        `Low stock alert: "${product.name}" will have ${remaining} unit(s) remaining after this bill.`,
        'warning'
      );
    }

    renderCartAndTotals();
    return true;
  }

  function addProductByCode(rawInput) {
    let code = String(rawInput || '').trim();
    if (!code) return false;

    // Support JSON QR payload like {"code":"049000100014"}
    if (code.startsWith('{') && code.endsWith('}')) {
      try {
        const parsed = JSON.parse(code);
        if (parsed && parsed.code) code = String(parsed.code).trim();
      } catch (_err) {
        // treat as plain code
      }
    }

    const digitsOnly = code.replace(/\D/g, '');
    const expandedScanned = /^[01]\d{7}$/.test(digitsOnly) ? UpcBarcode.expandUpcEToUpcA(digitsOnly) : null;

    const product = state.products.find((p) => {
      const pCode = String(p.code || '').trim();
      if (pCode.toLowerCase() === code.toLowerCase()) return true;
      const pDigits = pCode.replace(/\D/g, '');
      if (digitsOnly && pDigits === digitsOnly) return true;
      if (expandedScanned && pDigits === expandedScanned) return true;
      if (/^[01]\d{7}$/.test(pDigits) && UpcBarcode.expandUpcEToUpcA(pDigits) === digitsOnly) return true;
      return false;
    });

    const added = addProductToBill(product, 1);
    if (added) {
      showToast(`Added ${product.name}`, 'success');
    }
    return added;
  }

  function renderSearchDropdown(query) {
    const dropdown = document.getElementById('bill-search-dropdown');
    const q = String(query || '').trim().toLowerCase();
    if (!q) {
      dropdown.classList.add('hidden');
      state.searchDropdownIndex = -1;
      return;
    }

    const matches = state.products
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.code.toLowerCase().includes(q) ||
          (p.category || '').toLowerCase().includes(q)
      )
      .slice(0, 8);

    if (matches.length === 0) {
      dropdown.innerHTML = `<div class="search-option disabled"><span>No matching products found for "${escapeHtml(q)}"</span></div>`;
      dropdown.classList.remove('hidden');
      state.searchDropdownIndex = -1;
      return;
    }

    state.searchDropdownIndex = 0;
    dropdown.innerHTML = matches
      .map((p, idx) => {
        const out = p.stock <= 0;
        const stockText = out ? 'Out of stock' : `${p.stock} in stock`;
        const stockClass = out ? 'status-danger' : p.stock <= getLowThreshold(p) ? 'status-warn' : 'text-muted';
        return `
          <button type="button" class="search-option ${idx === 0 ? 'focused' : ''} ${out ? 'disabled' : ''}" data-product-id="${escapeHtml(p.id)}">
            <div>
              <div class="item-primary">${escapeHtml(p.name)}</div>
              <div class="item-sub mono">${escapeHtml(p.code)} · ${escapeHtml(p.category)} · GST ${p.gstRate}%</div>
            </div>
            <div class="search-option-right">
              <div class="mono item-primary">${escapeHtml(formatMoney(p.price))}</div>
              <div class="item-sub ${stockClass}">${stockText}</div>
            </div>
          </button>
        `;
      })
      .join('');
    dropdown.classList.remove('hidden');
  }

  function resetBillDraft() {
    state.billDraft = {
      billType: state.billDraft.billType,
      items: [],
      extraDiscount: 0,
      paymentMethod: 'Cash',
      paymentRef: '',
      amountPaid: '',
      manualPaidEdited: false,
    };
    document.getElementById('bill-customer-name').value = '';
    document.getElementById('bill-customer-phone').value = '';
    document.getElementById('bill-extra-discount').value = '0';
    document.getElementById('bill-payment-ref').value = '';
    document.getElementById('bill-amount-paid').value = '';
    document.getElementById('bill-product-search').value = '';
    document.getElementById('bill-barcode-input').value = '';
    showLookupFeedback('');
    document.getElementById('bill-checkout-error').classList.add('hidden');
    renderBillingView();
  }

  function completeAndSaveBill() {
    const errBox = document.getElementById('bill-checkout-error');
    errBox.classList.add('hidden');

    if (state.billDraft.items.length === 0) {
      errBox.textContent = 'Add at least one product before completing the bill.';
      errBox.className = 'inline-feedback error';
      return;
    }

    const customerName = document.getElementById('bill-customer-name').value.trim() || 'Walk-in Customer';
    const customerPhone = document.getElementById('bill-customer-phone').value.trim();

    if (customerPhone && !/^[0-9+\-\s]{7,15}$/.test(customerPhone)) {
      errBox.textContent = 'Enter a valid mobile number (7–15 digits) or leave blank.';
      errBox.className = 'inline-feedback error';
      return;
    }

    // Re-validate live stock for every line item
    for (let i = 0; i < state.billDraft.items.length; i++) {
      const line = state.billDraft.items[i];
      const prod = state.products.find((p) => p.id === line.productId);
      if (!prod) {
        errBox.textContent = `Product "${line.name}" no longer exists in inventory.`;
        errBox.className = 'inline-feedback error';
        return;
      }
      if (line.qty <= 0 || !Number.isInteger(line.qty)) {
        errBox.textContent = `Quantity for "${line.name}" must be a whole number of at least 1.`;
        errBox.className = 'inline-feedback error';
        return;
      }
      if (line.qty > prod.stock) {
        errBox.textContent = `Cannot bill ${line.qty} of "${prod.name}". Only ${prod.stock} available in stock.`;
        errBox.className = 'inline-feedback error';
        return;
      }
    }

    const totals = calculateBillTotals();
    const nowIso = new Date().toISOString();
    const billNumber = generateNextBillNumber(state.billDraft.billType);

    const newBill = {
      id: generateId('bill'),
      billNumber,
      billType: state.billDraft.billType,
      createdAt: nowIso,
      customerName,
      customerPhone,
      items: totals.computedItems,
      subtotal: totals.subtotal,
      itemDiscountTotal: totals.itemDiscountTotal,
      extraDiscount: totals.extraDiscount,
      totalDiscount: totals.totalDiscount,
      taxableTotal: totals.taxableTotal,
      gstTotal: totals.gstTotal,
      cgst: totals.cgst,
      sgst: totals.sgst,
      roundOff: totals.roundOff,
      grandTotal: totals.grandTotal,
      paymentMethod: state.billDraft.paymentMethod,
      paymentRef: document.getElementById('bill-payment-ref').value.trim(),
      amountPaid: totals.amountPaidNum,
      balanceDue: totals.balanceDue,
      changeDue: totals.changeDue,
      status: 'COMPLETED',
      cancelledAt: null,
      cancelReason: '',
      qrData: '',
    };
    newBill.qrData = buildBillQrPayload(newBill);

    // Deduct stock and record stock movements
    newBill.items.forEach((line) => {
      const prod = state.products.find((p) => p.id === line.productId);
      if (prod) {
        prod.stock = Math.max(0, prod.stock - line.qty);
        state.stockMovements.unshift({
          id: generateId('mov'),
          date: nowIso,
          productId: prod.id,
          productName: prod.name,
          productCode: prod.code,
          type: 'SALE',
          qtyChange: -line.qty,
          newStock: prod.stock,
          reference: billNumber,
        });
      }
    });

    // Upsert customer record when non-walk-in name or phone provided
    if (customerName !== 'Walk-in Customer' || customerPhone) {
      const existingCust = state.customers.find(
        (c) =>
          (customerPhone && c.phone === customerPhone) ||
          (c.name.toLowerCase() === customerName.toLowerCase() && !customerPhone)
      );
      if (existingCust) {
        existingCust.name = customerName;
        if (customerPhone) existingCust.phone = customerPhone;
        existingCust.lastVisit = nowIso;
      } else {
        state.customers.unshift({
          id: generateId('cust'),
          name: customerName,
          phone: customerPhone,
          lastVisit: nowIso,
        });
      }
    }

    state.bills.unshift(newBill);
    persistAllState();

    showToast(`Bill ${billNumber} saved (${formatMoney(newBill.grandTotal)}). Stock updated.`, 'success');
    resetBillDraft();
    openReceiptModal(newBill.id);
  }

  /* ========================================================================
     10. QR CODE GENERATION & CAMERA SCANNER
     ======================================================================== */
  function renderQrIntoElement(containerEl, text, size = 128) {
    containerEl.innerHTML = '';
    if (typeof window.QRCode === 'function') {
      try {
        new window.QRCode(containerEl, {
          text: String(text),
          width: size,
          height: size,
          colorDark: '#000000',
          colorLight: '#ffffff',
          correctLevel: window.QRCode.CorrectLevel ? window.QRCode.CorrectLevel.M : 0,
        });
        return true;
      } catch (_err) {
        // Fall through to fallback
      }
    }

    // Clear fallback if CDN script failed or offline
    const fallback = document.createElement('div');
    fallback.className = 'rcpt-qr-fallback';
    fallback.innerHTML = `
      <strong>QR Library Unavailable</strong><br/>
      Ensure internet access for <code>qrcodejs</code> CDN.<br/>
      Ref: <span class="mono">${escapeHtml(text)}</span>
    `;
    containerEl.appendChild(fallback);
    return false;
  }

  function openQrScannerModal() {
    const statusEl = document.getElementById('scanner-status-msg');
    const readerEl = document.getElementById('qr-reader');
    const manualInput = document.getElementById('scanner-manual-input');
    manualInput.value = '';
    statusEl.classList.add('hidden');
    readerEl.innerHTML = 'Initializing camera scanner...';

    openModal('scanner-modal');

    if (typeof window.Html5Qrcode !== 'function') {
      readerEl.innerHTML = 'Camera scanner library (html5-qrcode) could not load from CDN.';
      statusEl.textContent = 'Camera scanning requires internet access for the html5-qrcode CDN library. Use the manual product code input below instead.';
      statusEl.className = 'inline-feedback warning';
      setTimeout(() => manualInput.focus(), 60);
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      readerEl.innerHTML = 'Camera access is not supported in this browser context.';
      statusEl.textContent = 'Browser camera API is unavailable (requires HTTPS or localhost). Enter the product code manually below.';
      statusEl.className = 'inline-feedback warning';
      setTimeout(() => manualInput.focus(), 60);
      return;
    }

    try {
      readerEl.innerHTML = '';
      const formats = window.Html5QrcodeSupportedFormats
        ? [
            window.Html5QrcodeSupportedFormats.UPC_A,
            window.Html5QrcodeSupportedFormats.UPC_E,
            window.Html5QrcodeSupportedFormats.EAN_13,
            window.Html5QrcodeSupportedFormats.CODE_128,
            window.Html5QrcodeSupportedFormats.QR_CODE,
          ].filter((f) => f !== undefined)
        : undefined;
      state.html5QrScanner = formats && formats.length > 0
        ? new window.Html5Qrcode('qr-reader', { formatsToSupport: formats, verbose: false })
        : new window.Html5Qrcode('qr-reader');
      state.html5QrScanner
        .start(
          { facingMode: 'environment' },
          { fps: 10, qrbox: { width: 240, height: 140 } },
          (decodedText) => {
            stopQrScanner().then(() => {
              closeModal('scanner-modal');
              addProductByCode(decodedText);
            });
          },
          () => {
            // Ignore per-frame decode misses
          }
        )
        .then(() => {
          state.scannerRunning = true;
          statusEl.textContent = 'Point camera at a UPC-A / UPC-E product barcode.';
          statusEl.className = 'inline-feedback info';
        })
        .catch(() => {
          readerEl.innerHTML = 'Camera permission denied or no camera detected.';
          statusEl.textContent = 'Could not access camera. You can still type or scan a product code below.';
          statusEl.className = 'inline-feedback warning';
          manualInput.focus();
        });
    } catch (_err) {
      readerEl.innerHTML = 'Camera scanner unavailable.';
      statusEl.textContent = 'Use the manual product code input below.';
      statusEl.className = 'inline-feedback warning';
    }
  }

  function stopQrScanner() {
    if (state.html5QrScanner && state.scannerRunning) {
      state.scannerRunning = false;
      return state.html5QrScanner
        .stop()
        .then(() => {
          state.html5QrScanner.clear();
          state.html5QrScanner = null;
        })
        .catch(() => {
          state.html5QrScanner = null;
        });
    }
    state.html5QrScanner = null;
    state.scannerRunning = false;
    return Promise.resolve();
  }

  /* ========================================================================
     11. RECEIPT PREVIEW & PRINTING (58mm / 80mm / A4)
     ======================================================================== */
  function buildReceiptHtml(bill, widthMode) {
    const s = state.settings;
    const isGst = bill.billType === 'GST';
    const isNarrow = widthMode === '58mm';
    const docTitle = isGst ? 'TAX INVOICE' : 'CASH MEMO / BILL';

    const cancelledBanner =
      bill.status === 'CANCELLED'
        ? `<div class="rcpt-cancelled-banner">CANCELLED / VOID${bill.cancelReason ? ' — ' + escapeHtml(bill.cancelReason) : ''}</div>`
        : '';

    const gstinLine = isGst && s.gstin ? `<div>GSTIN: <span class="mono">${escapeHtml(s.gstin)}</span></div>` : '';

    let itemsTableHtml = '';
    if (isNarrow) {
      // Compact 58mm thermal layout
      itemsTableHtml = `
        <table class="rcpt-table">
          <thead>
            <tr>
              <th>Item</th>
              <th class="r-num">Qty</th>
              <th class="r-num">Amt</th>
            </tr>
          </thead>
          <tbody>
            ${bill.items
              .map((it) => {
                const subDetail = `${it.qty}x${Number(it.price).toFixed(2)}${it.discountPct > 0 ? ` -${it.discountPct}%` : ''}${isGst ? ` G${it.gstRate}%` : ''}`;
                return `
                  <tr>
                    <td>
                      <div>${escapeHtml(it.name)}</div>
                      <div style="font-size:0.86em;color:#333;">${escapeHtml(subDetail)}</div>
                    </td>
                    <td class="r-num">${it.qty}</td>
                    <td class="r-num">${Number(it.lineTotal).toFixed(2)}</td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      `;
    } else if (widthMode === '80mm') {
      itemsTableHtml = `
        <table class="rcpt-table">
          <thead>
            <tr>
              <th>Item</th>
              <th class="r-num">Qty</th>
              <th class="r-num">Rate</th>
              ${isGst ? '<th class="r-num">GST</th>' : ''}
              <th class="r-num">Amt</th>
            </tr>
          </thead>
          <tbody>
            ${bill.items
              .map(
                (it) => `
                  <tr>
                    <td>
                      ${escapeHtml(it.name)}
                      ${it.discountPct > 0 ? `<div style="font-size:0.85em;color:#333;">Disc ${it.discountPct}% (-${Number(it.lineDiscount).toFixed(2)})</div>` : ''}
                    </td>
                    <td class="r-num">${it.qty}</td>
                    <td class="r-num">${Number(it.price).toFixed(2)}</td>
                    ${isGst ? `<td class="r-num">${it.gstRate}%</td>` : ''}
                    <td class="r-num">${Number(it.lineTotal).toFixed(2)}</td>
                  </tr>
                `
              )
              .join('')}
          </tbody>
        </table>
      `;
    } else {
      // A4 full invoice table
      itemsTableHtml = `
        <table class="rcpt-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Item Description</th>
              <th class="r-num">Qty</th>
              <th class="r-num">Rate</th>
              <th class="r-num">Disc</th>
              ${isGst ? '<th class="r-num">GST %</th><th class="r-num">Tax</th>' : ''}
              <th class="r-num">Amount</th>
            </tr>
          </thead>
          <tbody>
            ${bill.items
              .map(
                (it, idx) => `
                  <tr>
                    <td class="mono">${idx + 1}</td>
                    <td>
                      <div><strong>${escapeHtml(it.name)}</strong></div>
                      <div style="font-size:0.85em;color:#444;" class="mono">${escapeHtml(it.code)}</div>
                    </td>
                    <td class="r-num mono">${it.qty}</td>
                    <td class="r-num mono">${escapeHtml(formatMoney(it.price))}</td>
                    <td class="r-num mono">${it.discountPct > 0 ? `${it.discountPct}%` : '-'}</td>
                    ${isGst ? `<td class="r-num mono">${it.gstRate}%</td><td class="r-num mono">${escapeHtml(formatMoney(it.lineTax))}</td>` : ''}
                    <td class="r-num mono"><strong>${escapeHtml(formatMoney(it.lineTotal))}</strong></td>
                  </tr>
                `
              )
              .join('')}
          </tbody>
        </table>
      `;
    }

    const taxSummaryRows = isGst
      ? `
        <div class="rcpt-sum-row"><span>Taxable Amount</span><span class="mono">${escapeHtml(formatMoney(bill.taxableTotal))}</span></div>
        <div class="rcpt-sum-row"><span>CGST</span><span class="mono">${escapeHtml(formatMoney(bill.cgst))}</span></div>
        <div class="rcpt-sum-row"><span>SGST</span><span class="mono">${escapeHtml(formatMoney(bill.sgst))}</span></div>
        <div class="rcpt-sum-row"><span>Total GST</span><span class="mono">${escapeHtml(formatMoney(bill.gstTotal))}</span></div>
      `
      : '';

    return `
      <div class="rcpt-center">
        <div class="rcpt-shop-name">${escapeHtml(s.shopName)}</div>
        <div>${escapeHtml(s.address)}</div>
        <div>Ph: ${escapeHtml(s.phone)}${s.email ? ` · ${escapeHtml(s.email)}` : ''}</div>
        ${gstinLine}
        <div class="rcpt-doc-title">${docTitle}</div>
      </div>

      ${cancelledBanner}

      <div class="rcpt-meta">
        <div class="rcpt-meta-row"><span>Bill No:</span><strong class="mono">${escapeHtml(bill.billNumber)}</strong></div>
        <div class="rcpt-meta-row"><span>Date:</span><span class="mono">${escapeHtml(formatDateTime(bill.createdAt))}</span></div>
        <div class="rcpt-meta-row"><span>Customer:</span><span>${escapeHtml(bill.customerName || 'Walk-in Customer')}</span></div>
        ${bill.customerPhone ? `<div class="rcpt-meta-row"><span>Mobile:</span><span class="mono">${escapeHtml(bill.customerPhone)}</span></div>` : ''}
      </div>

      <hr class="rcpt-hr" />
      ${itemsTableHtml}
      <hr class="rcpt-hr" />

      <div class="rcpt-summary">
        <div class="rcpt-sum-row"><span>Subtotal</span><span class="mono">${escapeHtml(formatMoney(bill.subtotal))}</span></div>
        ${bill.totalDiscount > 0 ? `<div class="rcpt-sum-row"><span>Total Discount</span><span class="mono">-${escapeHtml(formatMoney(bill.totalDiscount))}</span></div>` : ''}
        ${taxSummaryRows}
        ${bill.roundOff !== 0 ? `<div class="rcpt-sum-row"><span>Round Off</span><span class="mono">${escapeHtml(formatMoney(bill.roundOff))}</span></div>` : ''}
        <div class="rcpt-sum-row rcpt-grand"><span>GRAND TOTAL</span><span class="mono">${escapeHtml(formatMoney(bill.grandTotal))}</span></div>
        <div class="rcpt-sum-row"><span>Payment Mode</span><span>${escapeHtml(bill.paymentMethod)}${bill.paymentRef ? ` (${escapeHtml(bill.paymentRef)})` : ''}</span></div>
        <div class="rcpt-sum-row"><span>Paid Amount</span><span class="mono">${escapeHtml(formatMoney(bill.amountPaid))}</span></div>
        ${bill.changeDue > 0 ? `<div class="rcpt-sum-row"><span>Change Returned</span><span class="mono">${escapeHtml(formatMoney(bill.changeDue))}</span></div>` : ''}
        ${bill.balanceDue > 0 ? `<div class="rcpt-sum-row"><span>Balance Due</span><span class="mono">${escapeHtml(formatMoney(bill.balanceDue))}</span></div>` : ''}
      </div>

      <div class="rcpt-qr-wrap">
        <div class="rcpt-qr-box" id="receipt-qr-slot"></div>
        <div class="rcpt-qr-ref mono">${escapeHtml(bill.billNumber)} · Scan to verify bill</div>
      </div>

      <div class="rcpt-footer">
        <div>${escapeHtml(s.footerMessage || 'Thank you for your business!')}</div>
      </div>
    `;
  }

  function renderReceiptPreview() {
    const bill = state.bills.find((b) => b.id === state.currentReceiptBillId);
    if (!bill) return;

    const widthMode = state.currentReceiptWidth;
    const paper = document.getElementById('receipt-paper');
    paper.className = `receipt-paper receipt-${widthMode}`;
    paper.innerHTML = buildReceiptHtml(bill, widthMode);

    document.querySelectorAll('#receipt-width-group .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.width === widthMode);
    });

    const qrSize = widthMode === '58mm' ? 92 : widthMode === '80mm' ? 112 : 124;
    const qrSlot = paper.querySelector('#receipt-qr-slot');
    if (qrSlot) {
      renderQrIntoElement(qrSlot, bill.qrData || buildBillQrPayload(bill), qrSize);
    }
  }

  function openReceiptModal(billId) {
    const bill = state.bills.find((b) => b.id === billId);
    if (!bill) {
      showToast('Bill record not found.', 'error');
      return;
    }
    state.currentReceiptBillId = billId;
    state.currentReceiptWidth = state.settings.defaultPrintWidth || '80mm';
    document.getElementById('receipt-modal-title').textContent = `Receipt · ${bill.billNumber}`;
    renderReceiptPreview();
    openModal('receipt-modal');
  }

  function triggerBrowserPrint(onBlockedFallback) {
    let beforePrintFired = false;
    const onBeforePrint = () => {
      beforePrintFired = true;
    };
    window.addEventListener('beforeprint', onBeforePrint, { once: true });

    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let printThrew = false;
    try {
      window.print();
    } catch (_err) {
      printThrew = true;
    } finally {
      window.removeEventListener('beforeprint', onBeforePrint);
    }

    const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt;
    const blockedBySandbox = printThrew || (!beforePrintFired && elapsed < 80);

    if (blockedBySandbox && typeof onBlockedFallback === 'function') {
      onBlockedFallback();
      return false;
    }
    return true;
  }

  function printCurrentReceipt() {
    const sourcePaper = document.getElementById('receipt-paper');
    const printArea = document.getElementById('print-receipt-area');
    if (!sourcePaper || !printArea) return;

    // Clone receipt into dedicated print container
    const clone = sourcePaper.cloneNode(true);

    // Convert any QR <canvas> to static <img> data URL so print engine never renders a blank canvas
    const srcCanvas = sourcePaper.querySelector('canvas');
    const dstQrBox = clone.querySelector('#receipt-qr-slot');
    if (srcCanvas && dstQrBox) {
      try {
        const dataUrl = srcCanvas.toDataURL('image/png');
        dstQrBox.innerHTML = `<img src="${dataUrl}" alt="Bill QR Code" style="width:${srcCanvas.width}px;height:${srcCanvas.height}px;display:block;" />`;
      } catch (_err) {
        // Fallback: keep cloned img if qrcodejs already rendered one
      }
    }

    printArea.innerHTML = '';
    printArea.appendChild(clone);
    void printArea.offsetHeight;

    triggerBrowserPrint(() => {
      showToast('Direct printing is restricted in this embedded preview. Open the app in a full browser tab to print.', 'warning');
    });
  }

  /* ========================================================================
     12. PRODUCTS & STOCK MANAGEMENT VIEW
     ======================================================================== */
  function renderProductsView() {
    document.getElementById('tab-inventory-list').classList.toggle('active', state.activeProductSubtab === 'inventory');
    document.getElementById('tab-stock-movements').classList.toggle('active', state.activeProductSubtab === 'movements');
    document.getElementById('subtab-inventory').classList.toggle('hidden', state.activeProductSubtab !== 'inventory');
    document.getElementById('subtab-movements').classList.toggle('hidden', state.activeProductSubtab !== 'movements');

    if (state.activeProductSubtab === 'inventory') {
      renderProductsTable();
    } else {
      renderMovementsTable();
    }
  }

  function renderProductsTable() {
    // Sync category filter options
    const catSelect = document.getElementById('prod-category-filter');
    const currentCat = catSelect.value;
    const categories = Array.from(new Set(state.products.map((p) => p.category).filter(Boolean))).sort();
    catSelect.innerHTML =
      '<option value="">All Categories</option>' +
      categories.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    catSelect.value = categories.includes(currentCat) ? currentCat : '';

    const q = document.getElementById('prod-search-input').value.trim().toLowerCase();
    const catFilter = catSelect.value;
    const stockFilter = document.getElementById('prod-stock-filter').value;

    const filtered = state.products.filter((p) => {
      if (q && !p.name.toLowerCase().includes(q) && !p.code.toLowerCase().includes(q)) return false;
      if (catFilter && p.category !== catFilter) return false;
      const threshold = getLowThreshold(p);
      if (stockFilter === 'out' && p.stock > 0) return false;
      if (stockFilter === 'low' && (p.stock <= 0 || p.stock > threshold)) return false;
      if (stockFilter === 'in' && p.stock <= threshold) return false;
      return true;
    });

    const tbody = document.getElementById('products-table-body');
    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8"><div class="empty-state"><div class="empty-state-title">No matching products</div>Adjust filters or click "+ Add Product" to add inventory.</div></td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((p) => {
        const threshold = getLowThreshold(p);
        let statusHtml = '<span class="status-text status-ok">In Stock</span>';
        if (p.stock <= 0) {
          statusHtml = '<span class="status-text status-danger">Out of Stock</span>';
        } else if (p.stock <= threshold) {
          statusHtml = '<span class="status-text status-warn">Low Stock</span>';
        }

        const fmt = p.barcodeType || UpcBarcode.detectFormat(p.code) || 'UPC-A';

        return `
          <tr>
            <td>
              <div class="mono item-primary">${escapeHtml(p.code)}</div>
              <div class="item-sub">${escapeHtml(fmt)}</div>
            </td>
            <td class="item-primary">${escapeHtml(p.name)}</td>
            <td class="text-muted">${escapeHtml(p.category)}</td>
            <td class="num mono">${escapeHtml(formatMoney(p.price))}</td>
            <td class="num mono">${p.gstRate}%</td>
            <td class="num mono item-primary">${p.stock}</td>
            <td>${statusHtml}</td>
            <td class="actions-col">
              <div class="row-actions">
                <button type="button" class="table-action-link" data-prod-action="restock" data-id="${escapeHtml(p.id)}">Stock</button>
                <button type="button" class="table-action-link secondary" data-prod-action="qr" data-id="${escapeHtml(p.id)}">UPC</button>
                <button type="button" class="table-action-link secondary" data-prod-action="edit" data-id="${escapeHtml(p.id)}">Edit</button>
                <button type="button" class="table-action-link danger" data-prod-action="delete" data-id="${escapeHtml(p.id)}">Delete</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function renderMovementsTable() {
    const q = document.getElementById('move-search-input').value.trim().toLowerCase();
    const typeFilter = document.getElementById('move-type-filter').value;

    const typeLabels = {
      SALE: 'Sale Deduction',
      RESTOCK: 'Restock',
      ADJUSTMENT: 'Adjustment',
      CANCEL_RESTORE: 'Bill Cancelled',
      INITIAL: 'Initial Stock',
    };

    const filtered = state.stockMovements.filter((m) => {
      if (typeFilter && m.type !== typeFilter) return false;
      if (
        q &&
        !(m.productName || '').toLowerCase().includes(q) &&
        !(m.productCode || '').toLowerCase().includes(q) &&
        !(m.reference || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });

    const tbody = document.getElementById('movements-table-body');
    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6"><div class="empty-state"><div class="empty-state-title">No stock movements found</div>Sales, restocks, adjustments, and cancelled bills are logged automatically.</div></td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((m) => {
        const sign = m.qtyChange > 0 ? '+' : '';
        const changeClass = m.qtyChange > 0 ? 'status-ok' : 'status-danger';
        return `
          <tr>
            <td class="mono text-muted">${escapeHtml(formatDateTime(m.date))}</td>
            <td>
              <div class="item-primary">${escapeHtml(m.productName)}</div>
              <div class="item-sub mono">${escapeHtml(m.productCode)}</div>
            </td>
            <td>${escapeHtml(typeLabels[m.type] || m.type)}</td>
            <td class="num mono"><span class="status-text ${changeClass}">${sign}${m.qtyChange}</span></td>
            <td class="num mono">${m.newStock}</td>
            <td class="text-muted">${escapeHtml(m.reference || '-')}</td>
          </tr>
        `;
      })
      .join('');
  }

  function syncProductCodeInputMeta() {
    const typeSelect = document.getElementById('prod-barcode-type');
    const codeInput = document.getElementById('prod-code');
    if (!typeSelect || !codeInput) return;
    if (typeSelect.value === 'UPC-E') {
      codeInput.maxLength = 8;
      codeInput.placeholder = '8-digit UPC-E (starts 0 or 1)';
    } else {
      codeInput.maxLength = 12;
      codeInput.placeholder = '12-digit UPC-A';
    }
  }

  function openProductModal(productId = null) {
    const errEl = document.getElementById('product-form-error');
    errEl.classList.add('hidden');
    document.getElementById('product-form').reset();

    if (productId) {
      const p = state.products.find((item) => item.id === productId);
      if (!p) return;
      const fmt = p.barcodeType || UpcBarcode.detectFormat(p.code) || 'UPC-A';
      document.getElementById('product-modal-title').textContent = 'Edit Product';
      document.getElementById('product-submit-btn').textContent = 'Update Product';
      document.getElementById('prod-id').value = p.id;
      document.getElementById('prod-name').value = p.name;
      document.getElementById('prod-barcode-type').value = fmt;
      document.getElementById('prod-code').value = p.code;
      document.getElementById('prod-category').value = p.category;
      document.getElementById('prod-price').value = p.price;
      document.getElementById('prod-gst').value = String(p.gstRate);
      document.getElementById('prod-stock').value = p.stock;
      document.getElementById('prod-low-threshold').value = p.lowStockThreshold || state.settings.lowStockThreshold;
    } else {
      document.getElementById('product-modal-title').textContent = 'Add Product';
      document.getElementById('product-submit-btn').textContent = 'Save Product';
      document.getElementById('prod-id').value = '';
      document.getElementById('prod-barcode-type').value = 'UPC-A';
      document.getElementById('prod-code').value = UpcBarcode.generateUnique(
        'UPC-A',
        state.products.map((p) => p.code),
        state.products.length + 1
      );
      document.getElementById('prod-low-threshold').value = state.settings.lowStockThreshold;
    }

    syncProductCodeInputMeta();
    openModal('product-modal');
    document.getElementById('prod-name').focus();
  }

  function saveProductFromForm(e) {
    e.preventDefault();
    const errEl = document.getElementById('product-form-error');
    errEl.classList.add('hidden');

    const id = document.getElementById('prod-id').value;
    const name = document.getElementById('prod-name').value.trim();
    const barcodeType = document.getElementById('prod-barcode-type').value === 'UPC-E' ? 'UPC-E' : 'UPC-A';
    const rawCode = document.getElementById('prod-code').value.trim();
    const category = document.getElementById('prod-category').value.trim() || 'General';
    const price = Number(document.getElementById('prod-price').value);
    const gstRate = Number(document.getElementById('prod-gst').value);
    const stock = parseInt(document.getElementById('prod-stock').value, 10);
    const lowStockThreshold = parseInt(document.getElementById('prod-low-threshold').value, 10) || state.settings.lowStockThreshold;

    if (!name || !rawCode) {
      errEl.textContent = 'Product Name and UPC Barcode Number are required.';
      errEl.className = 'inline-feedback error';
      return;
    }

    const upcCheck = UpcBarcode.validateAndNormalize(rawCode, barcodeType);
    if (!upcCheck.valid) {
      errEl.textContent = upcCheck.error;
      errEl.className = 'inline-feedback error';
      return;
    }
    const code = upcCheck.code;

    if (Number.isNaN(price) || price < 0) {
      errEl.textContent = 'Price must be a valid non-negative number.';
      errEl.className = 'inline-feedback error';
      return;
    }
    if (Number.isNaN(stock) || stock < 0) {
      errEl.textContent = 'Stock quantity must be 0 or greater.';
      errEl.className = 'inline-feedback error';
      return;
    }

    const duplicate = state.products.find(
      (p) => p.code.toLowerCase() === code.toLowerCase() && p.id !== id
    );
    if (duplicate) {
      errEl.textContent = `UPC barcode "${code}" is already assigned to "${duplicate.name}".`;
      errEl.className = 'inline-feedback error';
      return;
    }

    const nowIso = new Date().toISOString();

    if (id) {
      const existing = state.products.find((p) => p.id === id);
      if (!existing) return;
      const oldStock = existing.stock;
      existing.name = name;
      existing.barcodeType = upcCheck.type;
      existing.code = code;
      existing.category = category;
      existing.price = round2(price);
      existing.gstRate = gstRate;
      existing.stock = stock;
      existing.lowStockThreshold = lowStockThreshold;

      if (stock !== oldStock) {
        state.stockMovements.unshift({
          id: generateId('mov'),
          date: nowIso,
          productId: existing.id,
          productName: existing.name,
          productCode: existing.code,
          type: 'ADJUSTMENT',
          qtyChange: stock - oldStock,
          newStock: stock,
          reference: 'Edited via Product Catalog',
        });
      }
      showToast(`Updated "${name}" (${upcCheck.type}: ${code}).`, 'success');
    } else {
      const newProd = {
        id: generateId('prod'),
        name,
        barcodeType: upcCheck.type,
        code,
        category,
        price: round2(price),
        gstRate,
        stock,
        lowStockThreshold,
      };
      state.products.unshift(newProd);
      if (stock > 0) {
        state.stockMovements.unshift({
          id: generateId('mov'),
          date: nowIso,
          productId: newProd.id,
          productName: newProd.name,
          productCode: newProd.code,
          type: 'INITIAL',
          qtyChange: stock,
          newStock: stock,
          reference: 'Opening Stock',
        });
      }
      showToast(`Added "${name}" (${upcCheck.type}: ${code}).`, 'success');
    }

    persistAllState();
    closeModal('product-modal');
    renderActiveView();
  }

  function openRestockModal(productId) {
    const p = state.products.find((item) => item.id === productId);
    if (!p) return;

    document.getElementById('restock-form-error').classList.add('hidden');
    document.getElementById('restock-prod-id').value = p.id;
    document.getElementById('restock-prod-info').innerHTML =
      `<strong>${escapeHtml(p.name)}</strong> <span class="mono text-muted">(${escapeHtml(p.code)})</span><br/>Current Stock: <strong class="mono">${p.stock}</strong>`;
    document.getElementById('restock-type').value = 'RESTOCK';
    document.getElementById('restock-qty').value = '10';
    document.getElementById('restock-note').value = '';
    openModal('restock-modal');
    document.getElementById('restock-qty').focus();
  }

  function saveRestockForm(e) {
    e.preventDefault();
    const errEl = document.getElementById('restock-form-error');
    errEl.classList.add('hidden');

    const prodId = document.getElementById('restock-prod-id').value;
    const type = document.getElementById('restock-type').value;
    const qty = parseInt(document.getElementById('restock-qty').value, 10);
    const note = document.getElementById('restock-note').value.trim();
    const prod = state.products.find((p) => p.id === prodId);

    if (!prod) return;
    if (Number.isNaN(qty) || qty <= 0) {
      errEl.textContent = 'Enter a valid quantity of at least 1.';
      errEl.className = 'inline-feedback error';
      return;
    }

    const delta = type === 'RESTOCK' ? qty : -qty;
    if (prod.stock + delta < 0) {
      errEl.textContent = `Cannot reduce by ${qty}. Current stock is only ${prod.stock}.`;
      errEl.className = 'inline-feedback error';
      return;
    }

    prod.stock += delta;
    state.stockMovements.unshift({
      id: generateId('mov'),
      date: new Date().toISOString(),
      productId: prod.id,
      productName: prod.name,
      productCode: prod.code,
      type,
      qtyChange: delta,
      newStock: prod.stock,
      reference: note || (type === 'RESTOCK' ? 'Stock Replenishment' : 'Manual Reduction'),
    });

    persistAllState();
    closeModal('restock-modal');
    showToast(`Stock for "${prod.name}" updated to ${prod.stock}.`, 'success');
    renderActiveView();
  }

  function openProductQrModal(productId) {
    const p = state.products.find((item) => item.id === productId);
    if (!p) return;

    state.currentBarcodeProductId = p.id;
    const fmt = p.barcodeType || UpcBarcode.detectFormat(p.code) || 'UPC-A';
    document.getElementById('product-qr-title').textContent = `Product ${fmt} Barcode Label`;
    document.getElementById('product-qr-name').textContent = p.name;
    document.getElementById('product-qr-code').textContent = `${fmt} · ${p.code}`;
    document.getElementById('product-qr-price').textContent = formatMoney(p.price);

    const barcodeBox = document.getElementById('product-qr-canvas');
    barcodeBox.innerHTML = UpcBarcode.createSvgString(p.code, fmt, {
      moduleWidth: fmt === 'UPC-E' ? 2.6 : 2.1,
      barHeight: 74,
      guardExtension: 9,
      fontSize: 13,
    });
    openModal('product-qr-modal');
  }

  function downloadSingleBarcodeSvg(productId) {
    const p = state.products.find((item) => item.id === productId);
    if (!p) return;
    const fmt = p.barcodeType || UpcBarcode.detectFormat(p.code) || 'UPC-A';
    const svg = UpcBarcode.createSvgString(p.code, fmt, {
      moduleWidth: 2.5,
      barHeight: 80,
      guardExtension: 10,
      fontSize: 14,
    });
    const filename = `upc-${p.code}.svg`;
    triggerFileDownload(svg, filename, 'image/svg+xml;charset=utf-8');
    showToast(`Downloaded ${filename}`, 'success');
  }

  function renderBarcodeCardsToPngBlob(productsList, cols = 3) {
    const scale = 2;
    const cardW = 280;
    const cardH = 166;
    const gap = 18;
    const pad = 24;
    const numCols = Math.min(cols, Math.max(1, productsList.length));
    const numRows = Math.ceil(productsList.length / numCols);
    const totalW = pad * 2 + numCols * cardW + (numCols - 1) * gap;
    const totalH = pad * 2 + numRows * cardH + (numRows - 1) * gap;

    const canvas = document.createElement('canvas');
    canvas.width = totalW * scale;
    canvas.height = totalH * scale;
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, totalW, totalH);

    productsList.forEach((p, idx) => {
      const col = idx % numCols;
      const row = Math.floor(idx / numCols);
      const cx = pad + col * (cardW + gap);
      const cy = pad + row * (cardH + gap);
      const fmt = p.barcodeType || UpcBarcode.detectFormat(p.code) || 'UPC-A';

      ctx.strokeStyle = '#cbd2dc';
      ctx.lineWidth = 1;
      ctx.strokeRect(cx + 0.5, cy + 0.5, cardW - 1, cardH - 1);

      ctx.fillStyle = '#111827';
      ctx.font = '600 13px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      const title = p.name.length > 30 ? `${p.name.slice(0, 29)}…` : p.name;
      ctx.fillText(title, cx + cardW / 2, cy + 24);

      ctx.fillStyle = '#4b5563';
      ctx.font = '500 11.5px "IBM Plex Mono", monospace';
      ctx.fillText(`${fmt} · ${formatMoney(p.price)}`, cx + cardW / 2, cy + 42);

      UpcBarcode.drawOnCanvas(ctx, p.code, fmt, cx + 16, cy + 54, cardW - 32, 74);
    });

    return canvas.toDataURL('image/png');
  }

  function triggerDataUrlDownload(dataUrl, filename) {
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function downloadSingleBarcodePng(productId) {
    const p = state.products.find((item) => item.id === productId);
    if (!p) return;
    const dataUrl = renderBarcodeCardsToPngBlob([p], 1);
    const filename = `upc-${p.code}.png`;
    triggerDataUrlDownload(dataUrl, filename);
    showToast(`Downloaded ${filename}`, 'success');
  }

  function buildBarcodeCardsHtml(productsList, options = {}) {
    const includeShop = Boolean(options.includeShop);
    const shopName = state.settings.shopName || 'Retail Store';
    const isSingle = productsList.length === 1;
    return productsList
      .map((p) => {
        const fmt = p.barcodeType || UpcBarcode.detectFormat(p.code) || 'UPC-A';
        const svg = UpcBarcode.createSvgString(p.code, fmt, {
          moduleWidth: isSingle ? (fmt === 'UPC-E' ? 2.5 : 2.05) : (fmt === 'UPC-E' ? 2.2 : 1.85),
          barHeight: isSingle ? 68 : 58,
          guardExtension: isSingle ? 8 : 7,
          fontSize: isSingle ? 12 : 11,
        });
        return `
          <div class="barcode-label-card">
            ${includeShop ? `<div class="barcode-label-card-shop">${escapeHtml(shopName)}</div>` : ''}
            <div class="barcode-label-card-name" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</div>
            <div class="barcode-label-card-meta mono">${escapeHtml(fmt)} · ${escapeHtml(formatMoney(p.price))}</div>
            ${svg}
          </div>
        `;
      })
      .join('');
  }

  function buildPrintableBarcodesHtmlDocument(productsList) {
    const isSingle = productsList.length === 1;
    const shop = escapeHtml(state.settings.shopName || 'Retail Store');
    const heading = isSingle
      ? `${shop} — ${escapeHtml(productsList[0].name)} (${escapeHtml(productsList[0].code)})`
      : `${shop} — Product UPC Barcodes (${productsList.length})`;
    const cards = buildBarcodeCardsHtml(productsList, { includeShop: true });
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${heading}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 20px; color: #111827; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .head { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 16px; border-bottom: 1px solid #e2e6ec; padding-bottom: 10px; }
    .head h1 { margin: 0; font-size: 16px; }
    .head-actions { display: flex; align-items: center; gap: 10px; font-size: 12px; color: #6b7280; }
    .print-btn { background: #0f766e; color: #fff; border: none; border-radius: 6px; padding: 6px 14px; font-size: 13px; font-weight: 600; cursor: pointer; }
    .grid { display: grid; grid-template-columns: ${isSingle ? 'minmax(0, 74mm)' : 'repeat(3, minmax(0, 1fr))'}; ${isSingle ? 'justify-content: center;' : ''} gap: 14px; }
    .barcode-label-card { border: 1px solid #cbd2dc; border-radius: 6px; padding: 12px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 5px; break-inside: avoid; page-break-inside: avoid; }
    .barcode-label-card-shop { font-size: 10px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: #6b7280; }
    .barcode-label-card-name { font-size: 13px; font-weight: 600; color: #111827; }
    .barcode-label-card-meta { font-size: 11.5px; color: #374151; font-family: monospace; }
    svg { max-width: 100%; height: auto; display: block; }
    @media print { .no-print { display: none !important; } body { margin: 6mm; } }
  </style>
</head>
<body>
  <div class="head no-print">
    <h1>${heading}</h1>
    <div class="head-actions">
      <span>Generated ${escapeHtml(formatDateTime(new Date().toISOString()))}</span>
      <button type="button" class="print-btn" onclick="window.print()">${isSingle ? 'Print Label' : 'Print All Labels'}</button>
    </div>
  </div>
  <div class="grid">${cards}</div>
</body>
</html>`;
  }

  function openAllBarcodesModal() {
    renderAllBarcodesGrid();
    openModal('all-barcodes-modal');
  }

  function renderAllBarcodesGrid() {
    const grid = document.getElementById('all-barcodes-grid');
    const meta = document.getElementById('all-barcodes-meta');
    const upcaCount = state.products.filter((p) => (p.barcodeType || UpcBarcode.detectFormat(p.code)) === 'UPC-A').length;
    const upceCount = state.products.length - upcaCount;

    if (meta) {
      meta.textContent = `${state.products.length} products · ${upcaCount} UPC-A · ${upceCount} UPC-E`;
    }

    if (state.products.length === 0) {
      grid.innerHTML = `<div class="empty-state" style="grid-column: 1 / -1;"><div class="empty-state-title">No products available</div>Add products to generate and download UPC barcodes.</div>`;
      return;
    }

    grid.innerHTML = buildBarcodeCardsHtml(state.products);
  }

  function downloadAllBarcodesPngSheet() {
    if (state.products.length === 0) {
      showToast('No products available to download.', 'warning');
      return;
    }
    const dataUrl = renderBarcodeCardsToPngBlob(state.products, 3);
    const filename = `all-products-upc-barcodes-${toLocalDateKey(new Date())}.png`;
    triggerDataUrlDownload(dataUrl, filename);
    showToast(`Downloaded ${state.products.length} UPC barcodes as ${filename}`, 'success');
  }

  function downloadAllBarcodesHtmlSheet() {
    if (state.products.length === 0) {
      showToast('No products available to download.', 'warning');
      return;
    }
    const doc = buildPrintableBarcodesHtmlDocument(state.products);
    const filename = `all-products-upc-barcodes-${toLocalDateKey(new Date())}.html`;
    triggerFileDownload(doc, filename, 'text/html;charset=utf-8');
    showToast(`Downloaded printable barcode sheet: ${filename}`, 'success');
  }

  function printBarcodeLabels(productsList) {
    if (!productsList || productsList.length === 0) {
      showToast('No products to print.', 'warning');
      return;
    }
    const printArea = document.getElementById('print-receipt-area');
    if (!printArea) return;
    const isSingle = productsList.length === 1;
    printArea.innerHTML = `<div class="print-barcodes-sheet ${isSingle ? 'single-label' : ''}">${buildBarcodeCardsHtml(productsList, { includeShop: true })}</div>`;
    void printArea.offsetHeight;

    triggerBrowserPrint(() => {
      const doc = buildPrintableBarcodesHtmlDocument(productsList);
      const filename = isSingle
        ? `print-upc-label-${productsList[0].code}.html`
        : `print-all-upc-labels-${toLocalDateKey(new Date())}.html`;
      triggerFileDownload(doc, filename, 'text/html;charset=utf-8');
      showToast(
        `Direct print is blocked inside this preview frame — downloaded ready-to-print label file (${filename}). Open it in your browser to print.`,
        'info'
      );
    });
  }

  function convertAllProductsUpcFormat(targetType) {
    if (state.products.length === 0) {
      showToast('No products to convert.', 'warning');
      return;
    }
    showConfirmModal({
      title: `Convert All Products to ${targetType}?`,
      message: `Regenerate every product's barcode as a valid ${targetType === 'UPC-E' ? '8-digit UPC-E' : '12-digit UPC-A'} code? Existing sales history records will remain unchanged.`,
      confirmLabel: `Convert All to ${targetType}`,
      danger: false,
      onConfirm: () => {
        const used = [];
        state.products.forEach((p, idx) => {
          const nextCode = UpcBarcode.generateUnique(targetType, used, idx + 1);
          p.barcodeType = targetType;
          p.code = nextCode;
          used.push(nextCode);
        });
        persistAllState();
        renderAllBarcodesGrid();
        renderActiveView();
        showToast(`Converted all ${state.products.length} products to ${targetType}.`, 'success');
      },
    });
  }

  function confirmDeleteProduct(productId) {
    const p = state.products.find((item) => item.id === productId);
    if (!p) return;

    showConfirmModal({
      title: 'Delete Product',
      message: `Remove "${p.name}" (${p.code}) from your catalog? Historical bills will retain this item's name, but it will no longer be available for new bills.`,
      confirmLabel: 'Delete Product',
      danger: true,
      onConfirm: () => {
        state.products = state.products.filter((item) => item.id !== productId);
        // Also remove from active cart draft if present
        state.billDraft.items = state.billDraft.items.filter((it) => it.productId !== productId);
        persistAllState();
        showToast(`Deleted "${p.name}".`, 'info');
        renderActiveView();
      },
    });
  }

  /* ========================================================================
     13. BILL HISTORY & CANCELLATION (WITH STOCK RESTORATION)
     ======================================================================== */
  function renderHistoryView() {
    const q = document.getElementById('hist-search-input').value.trim().toLowerCase();
    const fromDate = document.getElementById('hist-date-from').value;
    const toDate = document.getElementById('hist-date-to').value;
    const typeFilter = document.getElementById('hist-type-filter').value;
    const statusFilter = document.getElementById('hist-status-filter').value;

    const filtered = [...state.bills]
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .filter((b) => {
        if (q) {
          const hay = `${b.billNumber} ${b.customerName} ${b.customerPhone}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        const dateKey = toLocalDateKey(b.createdAt);
        if (fromDate && dateKey < fromDate) return false;
        if (toDate && dateKey > toDate) return false;
        if (typeFilter && b.billType !== typeFilter) return false;
        if (statusFilter && b.status !== statusFilter) return false;
        return true;
      });

    const tbody = document.getElementById('history-table-body');
    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="10"><div class="empty-state"><div class="empty-state-title">No bills match your filters</div>Try clearing the search query or date range.</div></td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((b) => {
        const isCancelled = b.status === 'CANCELLED';
        const statusHtml = isCancelled
          ? `<span class="status-text status-danger" title="${escapeHtml(b.cancelReason || 'Cancelled')}">Cancelled</span>`
          : '<span class="status-text status-ok">Completed</span>';
        const typeLabel = b.billType === 'GST' ? 'GST' : 'Non-GST';
        const itemCount = b.items.reduce((acc, it) => acc + (Number(it.qty) || 0), 0);

        return `
          <tr>
            <td class="mono item-primary">${escapeHtml(b.billNumber)}</td>
            <td class="mono text-muted">${escapeHtml(formatDateTime(b.createdAt))}</td>
            <td>
              <div class="item-primary">${escapeHtml(b.customerName || 'Walk-in Customer')}</div>
              ${b.customerPhone ? `<div class="item-sub mono">${escapeHtml(b.customerPhone)}</div>` : ''}
            </td>
            <td class="text-muted">${typeLabel}</td>
            <td class="num mono">${itemCount}</td>
            <td class="num mono">${escapeHtml(formatMoney(b.gstTotal))}</td>
            <td class="num mono item-primary">${escapeHtml(formatMoney(b.grandTotal))}</td>
            <td>${escapeHtml(b.paymentMethod)}</td>
            <td>${statusHtml}</td>
            <td class="actions-col">
              <div class="row-actions">
                <button type="button" class="table-action-link" data-hist-action="receipt" data-id="${escapeHtml(b.id)}">View / Print</button>
                ${!isCancelled ? `<button type="button" class="table-action-link danger" data-hist-action="cancel" data-id="${escapeHtml(b.id)}">Cancel</button>` : ''}
              </div>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function confirmCancelBill(billId) {
    const bill = state.bills.find((b) => b.id === billId);
    if (!bill || bill.status === 'CANCELLED') return;

    showConfirmModal({
      title: `Cancel Bill ${bill.billNumber}`,
      message: `Void this bill (${formatMoney(bill.grandTotal)})? All billed item quantities will be restored to product stock and the bill record will remain archived as Cancelled.`,
      confirmLabel: 'Cancel Bill & Restore Stock',
      danger: true,
      showReason: true,
      reasonPlaceholder: 'e.g. Customer returned items / Billing mistake',
      onConfirm: (reason) => {
        const nowIso = new Date().toISOString();
        bill.status = 'CANCELLED';
        bill.cancelledAt = nowIso;
        bill.cancelReason = reason || 'Cancelled by cashier';

        // Restore stock for each billed item
        let restoredUnits = 0;
        bill.items.forEach((line) => {
          const prod = state.products.find((p) => p.id === line.productId);
          if (prod) {
            prod.stock += Number(line.qty) || 0;
            restoredUnits += Number(line.qty) || 0;
            state.stockMovements.unshift({
              id: generateId('mov'),
              date: nowIso,
              productId: prod.id,
              productName: prod.name,
              productCode: prod.code,
              type: 'CANCEL_RESTORE',
              qtyChange: Number(line.qty) || 0,
              newStock: prod.stock,
              reference: `Cancelled ${bill.billNumber}`,
            });
          }
        });

        persistAllState();
        showToast(`Bill ${bill.billNumber} cancelled. Restored ${restoredUnits} unit(s) to stock.`, 'warning');
        renderActiveView();
      },
    });
  }

  /* ========================================================================
     14. REPORTS VIEW (DAILY & MONTHLY SUMMARIES + CSV EXPORT)
     ======================================================================== */
  function getReportData() {
    const mode = state.activeReportTab;
    const monthPicker = document.getElementById('rep-month-picker');
    if (!monthPicker.value) {
      monthPicker.value = toLocalMonthKey(new Date());
    }
    const selectedMonth = monthPicker.value;

    const scopedBills =
      mode === 'daily'
        ? state.bills.filter((b) => toLocalMonthKey(b.createdAt) === selectedMonth)
        : state.bills;

    const groupMap = {};
    const paymentTotals = { Cash: 0, UPI: 0, Card: 0, Other: 0 };

    let netSales = 0;
    let totalGst = 0;
    let totalDiscount = 0;
    let activeCount = 0;
    let cancelledCount = 0;
    let gstBillCount = 0;
    let nonGstBillCount = 0;

    scopedBills.forEach((b) => {
      const key = mode === 'daily' ? toLocalDateKey(b.createdAt) : toLocalMonthKey(b.createdAt);
      if (!groupMap[key]) {
        groupMap[key] = {
          key,
          label: mode === 'daily' ? formatDateShort(key) : formatMonthLabel(key),
          activeBills: 0,
          cancelledBills: 0,
          taxable: 0,
          gst: 0,
          sales: 0,
        };
      }

      if (b.status === 'CANCELLED') {
        groupMap[key].cancelledBills += 1;
        cancelledCount += 1;
      } else {
        groupMap[key].activeBills += 1;
        groupMap[key].taxable = round2(groupMap[key].taxable + (Number(b.taxableTotal) || 0));
        groupMap[key].gst = round2(groupMap[key].gst + (Number(b.gstTotal) || 0));
        groupMap[key].sales = round2(groupMap[key].sales + (Number(b.grandTotal) || 0));

        netSales = round2(netSales + (Number(b.grandTotal) || 0));
        totalGst = round2(totalGst + (Number(b.gstTotal) || 0));
        totalDiscount = round2(totalDiscount + (Number(b.totalDiscount) || 0));
        activeCount += 1;
        if (b.billType === 'GST') gstBillCount += 1;
        else nonGstBillCount += 1;

        const method = paymentTotals[b.paymentMethod] !== undefined ? b.paymentMethod : 'Other';
        paymentTotals[method] = round2(paymentTotals[method] + (Number(b.grandTotal) || 0));
      }
    });

    const rows = Object.values(groupMap).sort((a, b) => b.key.localeCompare(a.key));
    return {
      mode,
      selectedMonth,
      rows,
      paymentTotals,
      netSales,
      totalGst,
      totalDiscount,
      activeCount,
      cancelledCount,
      gstBillCount,
      nonGstBillCount,
      avgBill: activeCount > 0 ? round2(netSales / activeCount) : 0,
    };
  }

  function renderReportsView() {
    const data = getReportData();
    const monthPicker = document.getElementById('rep-month-picker');
    monthPicker.classList.toggle('hidden', data.mode !== 'daily');

    document.getElementById('rep-tab-daily').classList.toggle('active', data.mode === 'daily');
    document.getElementById('rep-tab-monthly').classList.toggle('active', data.mode === 'monthly');
    document.getElementById('rep-table-title').textContent =
      data.mode === 'daily' ? `Daily Sales Breakdown (${formatMonthLabel(data.selectedMonth)})` : 'Monthly Sales Summary';
    document.getElementById('rep-col-period').textContent = data.mode === 'daily' ? 'Date' : 'Month';

    document.getElementById('rep-kpi-sales').textContent = formatMoney(data.netSales);
    document.getElementById('rep-kpi-bills').textContent = `${data.activeCount} active bill${data.activeCount === 1 ? '' : 's'}`;
    document.getElementById('rep-kpi-gst').textContent = formatMoney(data.totalGst);
    document.getElementById('rep-kpi-gst-split').textContent = `${data.gstBillCount} GST · ${data.nonGstBillCount} Non-GST`;
    document.getElementById('rep-kpi-discount').textContent = formatMoney(data.totalDiscount);
    document.getElementById('rep-kpi-avg').textContent = formatMoney(data.avgBill);
    document.getElementById('rep-kpi-voided').textContent = `${data.cancelledCount} cancelled excluded`;

    const tbody = document.getElementById('reports-table-body');
    if (data.rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6"><div class="empty-state"><div class="empty-state-title">No sales recorded for this period</div>Completed bills will appear in this summary automatically.</div></td></tr>`;
    } else {
      tbody.innerHTML = data.rows
        .map(
          (r) => `
            <tr>
              <td class="item-primary">${escapeHtml(r.label)}</td>
              <td class="num mono">${r.activeBills}</td>
              <td class="num mono text-muted">${r.cancelledBills}</td>
              <td class="num mono">${escapeHtml(formatMoney(r.taxable))}</td>
              <td class="num mono">${escapeHtml(formatMoney(r.gst))}</td>
              <td class="num mono item-primary">${escapeHtml(formatMoney(r.sales))}</td>
            </tr>
          `
        )
        .join('');
    }

    // Payment method split bars
    const splitEl = document.getElementById('payment-split-list');
    const methods = Object.entries(data.paymentTotals);
    if (data.netSales <= 0) {
      splitEl.innerHTML = `<div class="empty-state"><div class="empty-state-title">No collections yet</div>Payment totals appear once bills are completed.</div>`;
    } else {
      splitEl.innerHTML = methods
        .map(([method, total]) => {
          const pct = data.netSales > 0 ? Math.round((total / data.netSales) * 100) : 0;
          return `
            <div class="metric-bar-item">
              <div class="metric-bar-head">
                <span class="item-primary">${escapeHtml(method)}</span>
                <span class="mono">${escapeHtml(formatMoney(total))} <span class="text-muted">(${pct}%)</span></span>
              </div>
              <div class="metric-bar-track">
                <div class="metric-bar-fill" style="width:${pct}%"></div>
              </div>
            </div>
          `;
        })
        .join('');
    }

    const chartMonthKey = data.mode === 'daily' ? data.selectedMonth : toLocalMonthKey(new Date());
    syncDailyRevenueChart(chartMonthKey);
    renderMonthlyDailyCsvPanel(chartMonthKey);
  }

  function buildDailyRevenueChartPayload(monthKey) {
    const currentMonthKey = toLocalMonthKey(new Date());
    const targetMonthKey = /^\d{4}-\d{2}$/.test(String(monthKey || '')) ? monthKey : currentMonthKey;
    const [yearStr, monthStr] = targetMonthKey.split('-');
    const year = Number(yearStr);
    const monthIndex = Number(monthStr) - 1;
    const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
    const todayKey = toLocalDateKey(new Date());

    const dayBuckets = {};
    for (let day = 1; day <= daysInMonth; day++) {
      const dd = String(day).padStart(2, '0');
      const dateKey = `${yearStr}-${monthStr}-${dd}`;
      dayBuckets[dateKey] = {
        dateKey,
        dayLabel: String(day),
        fullDate: formatDateShort(dateKey),
        revenue: 0,
        gst: 0,
        billCount: 0,
        avgBill: 0,
        isToday: dateKey === todayKey,
      };
    }

    let totalRevenue = 0;
    let activeBillsCount = 0;

    state.bills.forEach((b) => {
      if (b.status === 'CANCELLED') return;
      const dateKey = toLocalDateKey(b.createdAt);
      if (!dayBuckets[dateKey]) return;

      const rev = Number(b.grandTotal) || 0;
      const gst = Number(b.gstTotal) || 0;
      dayBuckets[dateKey].revenue = round2(dayBuckets[dateKey].revenue + rev);
      dayBuckets[dateKey].gst = round2(dayBuckets[dateKey].gst + gst);
      dayBuckets[dateKey].billCount += 1;

      totalRevenue = round2(totalRevenue + rev);
      activeBillsCount += 1;
    });

    let peakDay = null;
    const days = Object.values(dayBuckets).map((bucket) => {
      bucket.avgBill = bucket.billCount > 0 ? round2(bucket.revenue / bucket.billCount) : 0;
      if (bucket.revenue > 0 && (!peakDay || bucket.revenue > peakDay.revenue)) {
        peakDay = { fullDate: bucket.fullDate, revenue: bucket.revenue };
      }
      return bucket;
    });

    return {
      monthKey: targetMonthKey,
      monthLabel: formatMonthLabel(targetMonthKey),
      isCurrentMonth: targetMonthKey === currentMonthKey,
      currency: state.settings.currency || '₹',
      totalRevenue,
      activeBillsCount,
      peakDay,
      days,
      onResetCurrentMonth: () => {
        const picker = document.getElementById('rep-month-picker');
        if (picker) {
          picker.value = toLocalMonthKey(new Date());
        }
        state.activeReportTab = 'daily';
        renderReportsView();
      },
    };
  }

  function syncDailyRevenueChart(monthKey) {
    const payload = buildDailyRevenueChartPayload(monthKey);
    window.__LEDGERPOINT_CHART_PAYLOAD__ = payload;
    if (window.LedgerPointChart && typeof window.LedgerPointChart.render === 'function') {
      window.LedgerPointChart.render(payload);
    } else {
      window.dispatchEvent(new CustomEvent('ledgerpoint:chart-update', { detail: payload }));
    }
  }

  function csvEscape(value) {
    if (value === null || value === undefined) return '';
    const str = String(value);
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function rowsToCsv(rows) {
    return rows.map((row) => row.map(csvEscape).join(',')).join('\r\n');
  }

  function downloadCsv(csvText, filename) {
    // Prefix UTF-8 BOM so Excel opens currency symbols (e.g. ₹) cleanly
    triggerFileDownload('\uFEFF' + csvText, filename, 'text/csv;charset=utf-8;');
  }

  function exportReportCsv() {
    const data = getReportData();
    if (data.rows.length === 0) {
      showToast('No report rows available to export.', 'warning');
      return;
    }

    const rows = [
      [data.mode === 'daily' ? 'Date' : 'Month', 'Active Bills', 'Cancelled Bills', 'Taxable Value', 'GST Tax', 'Net Sales'],
      ...data.rows.map((r) => [r.label, r.activeBills, r.cancelledBills, r.taxable.toFixed(2), r.gst.toFixed(2), r.sales.toFixed(2)]),
    ];

    const filename = data.mode === 'daily' ? `daily-sales-${data.selectedMonth}.csv` : 'monthly-sales-summary.csv';
    downloadCsv(rowsToCsv(rows), filename);
    showToast(`Exported ${filename}`, 'success');
  }

  /* ========================================================================
     14B. SINGLE MONTHLY DAILY-REPORT CSV & AUTO MONTH-END DOWNLOAD
     ======================================================================== */
  function getMonthEndDate(monthKey) {
    const [yearStr, monthStr] = String(monthKey).split('-');
    const year = Number(yearStr);
    const month = Number(monthStr);
    const lastDay = new Date(year, month, 0).getDate();
    return `${yearStr}-${monthStr}-${String(lastDay).padStart(2, '0')}`;
  }

  function getPreviousMonthKey(dateObj) {
    const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
    const prev = new Date(d.getFullYear(), d.getMonth() - 1, 1);
    return toLocalMonthKey(prev);
  }

  function buildSingleMonthlyDailyCsv(monthKey, includeTodayEvenIfZero = false) {
    const existingEntry = state.monthlyCsvArchive[monthKey] || {};
    const loggedDates = new Set(Array.isArray(existingEntry.explicitDates) ? existingEntry.explicitDates : []);
    const todayKey = toLocalDateKey(new Date());

    if (includeTodayEvenIfZero && toLocalMonthKey(new Date()) === monthKey) {
      loggedDates.add(todayKey);
    }

    const dayMap = {};
    const ensureDay = (dateKey) => {
      if (!dayMap[dateKey]) {
        dayMap[dateKey] = {
          dateKey,
          dateLabel: formatDateShort(dateKey),
          activeBills: 0,
          cancelledBills: 0,
          gstBills: 0,
          nonGstBills: 0,
          subtotal: 0,
          discount: 0,
          taxable: 0,
          cgst: 0,
          sgst: 0,
          gst: 0,
          netSales: 0,
          cash: 0,
          upi: 0,
          card: 0,
          other: 0,
        };
      }
      return dayMap[dateKey];
    };

    // Preserve any days explicitly logged via "Add Today's Report to CSV"
    loggedDates.forEach((dk) => {
      if (dk.startsWith(`${monthKey}-`)) {
        ensureDay(dk);
      }
    });

    state.bills.forEach((b) => {
      if (toLocalMonthKey(b.createdAt) !== monthKey) return;
      const dateKey = toLocalDateKey(b.createdAt);
      const row = ensureDay(dateKey);

      if (b.status === 'CANCELLED') {
        row.cancelledBills += 1;
        return;
      }

      row.activeBills += 1;
      if (b.billType === 'GST') row.gstBills += 1;
      else row.nonGstBills += 1;

      row.subtotal = round2(row.subtotal + (Number(b.subtotal) || 0));
      row.discount = round2(row.discount + (Number(b.totalDiscount) || 0));
      row.taxable = round2(row.taxable + (Number(b.taxableTotal) || 0));
      row.cgst = round2(row.cgst + (Number(b.cgst) || 0));
      row.sgst = round2(row.sgst + (Number(b.sgst) || 0));
      row.gst = round2(row.gst + (Number(b.gstTotal) || 0));
      row.netSales = round2(row.netSales + (Number(b.grandTotal) || 0));

      const pm = b.paymentMethod || 'Other';
      if (pm === 'Cash') row.cash = round2(row.cash + (Number(b.grandTotal) || 0));
      else if (pm === 'UPI') row.upi = round2(row.upi + (Number(b.grandTotal) || 0));
      else if (pm === 'Card') row.card = round2(row.card + (Number(b.grandTotal) || 0));
      else row.other = round2(row.other + (Number(b.grandTotal) || 0));
    });

    const sortedDays = Object.values(dayMap).sort((a, b) => a.dateKey.localeCompare(b.dateKey));

    const totals = sortedDays.reduce(
      (acc, r) => {
        acc.activeBills += r.activeBills;
        acc.cancelledBills += r.cancelledBills;
        acc.gstBills += r.gstBills;
        acc.nonGstBills += r.nonGstBills;
        acc.subtotal = round2(acc.subtotal + r.subtotal);
        acc.discount = round2(acc.discount + r.discount);
        acc.taxable = round2(acc.taxable + r.taxable);
        acc.cgst = round2(acc.cgst + r.cgst);
        acc.sgst = round2(acc.sgst + r.sgst);
        acc.gst = round2(acc.gst + r.gst);
        acc.netSales = round2(acc.netSales + r.netSales);
        acc.cash = round2(acc.cash + r.cash);
        acc.upi = round2(acc.upi + r.upi);
        acc.card = round2(acc.card + r.card);
        acc.other = round2(acc.other + r.other);
        return acc;
      },
      {
        activeBills: 0,
        cancelledBills: 0,
        gstBills: 0,
        nonGstBills: 0,
        subtotal: 0,
        discount: 0,
        taxable: 0,
        cgst: 0,
        sgst: 0,
        gst: 0,
        netSales: 0,
        cash: 0,
        upi: 0,
        card: 0,
        other: 0,
      }
    );

    const header = [
      'Date',
      'Active Bills',
      'Cancelled Bills',
      'GST Bills',
      'Non-GST Bills',
      'Subtotal',
      'Total Discount',
      'Taxable Value',
      'CGST',
      'SGST',
      'Total GST',
      'Net Sales',
      'Cash',
      'UPI',
      'Card',
      'Other',
    ];

    const csvRows = [header];
    sortedDays.forEach((r) => {
      csvRows.push([
        r.dateKey,
        r.activeBills,
        r.cancelledBills,
        r.gstBills,
        r.nonGstBills,
        r.subtotal.toFixed(2),
        r.discount.toFixed(2),
        r.taxable.toFixed(2),
        r.cgst.toFixed(2),
        r.sgst.toFixed(2),
        r.gst.toFixed(2),
        r.netSales.toFixed(2),
        r.cash.toFixed(2),
        r.upi.toFixed(2),
        r.card.toFixed(2),
        r.other.toFixed(2),
      ]);
    });

    csvRows.push([
      `MONTHLY TOTAL (${formatMonthLabel(monthKey)})`,
      totals.activeBills,
      totals.cancelledBills,
      totals.gstBills,
      totals.nonGstBills,
      totals.subtotal.toFixed(2),
      totals.discount.toFixed(2),
      totals.taxable.toFixed(2),
      totals.cgst.toFixed(2),
      totals.sgst.toFixed(2),
      totals.gst.toFixed(2),
      totals.netSales.toFixed(2),
      totals.cash.toFixed(2),
      totals.upi.toFixed(2),
      totals.card.toFixed(2),
      totals.other.toFixed(2),
    ]);

    return {
      monthKey,
      filename: `daily-sales-report-${monthKey}.csv`,
      updatedAt: new Date().toISOString(),
      daysLogged: sortedDays.length,
      totalBills: totals.activeBills,
      totalSales: totals.netSales,
      explicitDates: Array.from(loggedDates),
      autoDownloadedAt: existingEntry.autoDownloadedAt || null,
      csvContent: rowsToCsv(csvRows),
    };
  }

  function syncMonthlyDailyCsvArchive(includeTodayMonthKey = null) {
    const currentMonthKey = toLocalMonthKey(new Date());
    const months = new Set([currentMonthKey]);
    state.bills.forEach((b) => {
      const mk = toLocalMonthKey(b.createdAt);
      if (mk) months.add(mk);
    });
    Object.keys(state.monthlyCsvArchive || {}).forEach((mk) => months.add(mk));

    const updatedArchive = {};
    months.forEach((mk) => {
      updatedArchive[mk] = buildSingleMonthlyDailyCsv(mk, mk === includeTodayMonthKey);
    });

    state.monthlyCsvArchive = updatedArchive;
    StorageService.save(STORAGE_KEYS.MONTHLY_CSV, state.monthlyCsvArchive);
    return state.monthlyCsvArchive[currentMonthKey];
  }

  function renderMonthlyDailyCsvPanel(targetMonthKey) {
    const monthKey = targetMonthKey || toLocalMonthKey(new Date());
    const entry = state.monthlyCsvArchive[monthKey] || buildSingleMonthlyDailyCsv(monthKey);
    const monthEndDate = getMonthEndDate(monthKey);

    const fileEl = document.getElementById('monthly-csv-filename');
    const rowsEl = document.getElementById('monthly-csv-rows-info');
    const schedEl = document.getElementById('monthly-csv-schedule-info');
    const toggleEl = document.getElementById('auto-month-end-toggle');

    if (fileEl) fileEl.textContent = entry.filename;
    if (rowsEl) {
      rowsEl.textContent = `${entry.daysLogged} day${entry.daysLogged === 1 ? '' : 's'} logged · ${formatMoney(entry.totalSales)}`;
    }
    if (schedEl) {
      if (entry.autoDownloadedAt) {
        schedEl.textContent = `Auto-downloaded on ${formatDateTime(entry.autoDownloadedAt)}`;
      } else if (state.settings.autoMonthEndCsv === false) {
        schedEl.textContent = 'Month-end auto-download paused';
      } else {
        schedEl.textContent = `Auto-downloads on month-end (${formatDateShort(monthEndDate)})`;
      }
    }
    if (toggleEl) {
      toggleEl.checked = state.settings.autoMonthEndCsv !== false;
    }
  }

  function downloadMonthlyDailyCsv(monthKey, markAsAutoDownloaded = false) {
    const targetMonth = monthKey || toLocalMonthKey(new Date());
    const entry = buildSingleMonthlyDailyCsv(targetMonth, true);
    if (markAsAutoDownloaded) {
      entry.autoDownloadedAt = new Date().toISOString();
    }
    state.monthlyCsvArchive[targetMonth] = entry;
    StorageService.save(STORAGE_KEYS.MONTHLY_CSV, state.monthlyCsvArchive);

    downloadCsv(entry.csvContent, entry.filename);
    if (state.activeView === 'reports') {
      renderMonthlyDailyCsvPanel(targetMonth);
    }
    return entry;
  }

  function checkAndTriggerMonthEndAutoDownload(forceNow = false) {
    if (!forceNow && state.settings.autoMonthEndCsv === false) {
      return false;
    }

    const now = new Date();
    const currentMonthKey = toLocalMonthKey(now);
    const lastDayOfCurrentMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const isMonthEndDay = now.getDate() === lastDayOfCurrentMonth;

    // 1. Force test OR today is the actual last day of the month
    if (forceNow || isMonthEndDay) {
      const existing = state.monthlyCsvArchive[currentMonthKey];
      if (forceNow || !existing || !existing.autoDownloadedAt) {
        const downloaded = downloadMonthlyDailyCsv(currentMonthKey, true);
        showToast(
          forceNow
            ? `Month-end auto-download tested: ${downloaded.filename}`
            : `Month-end daily report auto-downloaded: ${downloaded.filename}`,
          'success'
        );
        return true;
      }
    }

    // 2. Catch-up: if the previous month had bills and was never auto-downloaded (e.g. shop closed on month-end)
    const prevMonthKey = getPreviousMonthKey(now);
    const prevEntry = state.monthlyCsvArchive[prevMonthKey];
    if (prevEntry && prevEntry.daysLogged > 0 && !prevEntry.autoDownloadedAt) {
      const downloaded = downloadMonthlyDailyCsv(prevMonthKey, true);
      showToast(`Previous month-end report auto-downloaded: ${downloaded.filename}`, 'success');
      return true;
    }

    return false;
  }

  /* ========================================================================
     15. SETTINGS, JSON BACKUP EXPORT & VALIDATED RESTORE
     ======================================================================== */
  function renderSettingsView() {
    const s = state.settings;
    document.getElementById('set-shop-name').value = s.shopName || '';
    document.getElementById('set-shop-phone').value = s.phone || '';
    document.getElementById('set-shop-address').value = s.address || '';
    document.getElementById('set-shop-email').value = s.email || '';
    document.getElementById('set-shop-gstin').value = s.gstin || '';
    document.getElementById('set-currency').value = s.currency || '₹';
    document.getElementById('set-gst-prefix').value = s.gstPrefix || 'INV';
    document.getElementById('set-nongst-prefix').value = s.nonGstPrefix || 'BILL';
    document.getElementById('set-low-stock').value = s.lowStockThreshold || 10;
    document.getElementById('set-print-width').value = s.defaultPrintWidth || '80mm';
    document.getElementById('set-footer-msg').value = s.footerMessage || '';

    document.getElementById('stat-products-count').textContent = String(state.products.length);
    document.getElementById('stat-bills-count').textContent = String(state.bills.length);
    document.getElementById('stat-customers-count').textContent = String(state.customers.length);
    document.getElementById('stat-movements-count').textContent = String(state.stockMovements.length);
    document.getElementById('stat-storage-size').textContent = `${StorageService.getStorageSizeKB()} KB`;
  }

  function saveSettingsForm(e) {
    e.preventDefault();
    const shopName = document.getElementById('set-shop-name').value.trim();
    const phone = document.getElementById('set-shop-phone').value.trim();
    const address = document.getElementById('set-shop-address').value.trim();

    if (!shopName || !phone || !address) {
      showToast('Shop Name, Phone, and Address are required.', 'error');
      return;
    }

    state.settings = {
      shopName,
      phone,
      address,
      email: document.getElementById('set-shop-email').value.trim(),
      gstin: document.getElementById('set-shop-gstin').value.trim().toUpperCase(),
      currency: document.getElementById('set-currency').value.trim() || '₹',
      gstPrefix: (document.getElementById('set-gst-prefix').value.trim() || 'INV').toUpperCase(),
      nonGstPrefix: (document.getElementById('set-nongst-prefix').value.trim() || 'BILL').toUpperCase(),
      lowStockThreshold: Math.max(1, parseInt(document.getElementById('set-low-stock').value, 10) || 10),
      defaultPrintWidth: document.getElementById('set-print-width').value || '80mm',
      autoMonthEndCsv: state.settings.autoMonthEndCsv !== false,
      footerMessage: document.getElementById('set-footer-msg').value.trim(),
    };

    StorageService.save(STORAGE_KEYS.SETTINGS, state.settings);
    document.getElementById('sidebar-shop-name').textContent = state.settings.shopName;
    showToast('Shop settings saved.', 'success');
    renderSettingsView();
  }

  function triggerFileDownload(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportJsonBackup() {
    const backup = {
      app: 'LedgerPoint Retail Billing',
      version: '1.0',
      exportedAt: new Date().toISOString(),
      data: {
        products: state.products,
        bills: state.bills,
        customers: state.customers,
        settings: state.settings,
        stockMovements: state.stockMovements,
      },
    };
    const filename = `retail-billing-backup-${toLocalDateKey(new Date())}.json`;
    triggerFileDownload(JSON.stringify(backup, null, 2), filename, 'application/json');
    showToast(`Backup downloaded: ${filename}`, 'success');
  }

  function getFreshLocalStorageSnapshot() {
    return {
      products: StorageService.load(STORAGE_KEYS.PRODUCTS, StorageService.isValidArray, state.products),
      bills: StorageService.load(STORAGE_KEYS.BILLS, StorageService.isValidArray, state.bills),
      customers: StorageService.load(STORAGE_KEYS.CUSTOMERS, StorageService.isValidArray, state.customers),
      stockMovements: StorageService.load(STORAGE_KEYS.MOVEMENTS, StorageService.isValidArray, state.stockMovements),
      settings: Object.assign({}, DEFAULT_SETTINGS, StorageService.load(STORAGE_KEYS.SETTINGS, StorageService.isValidObject, state.settings)),
    };
  }

  function buildProductsCsvRows(products) {
    return [
      ['Product ID', 'Barcode Format', 'UPC Barcode', 'Product Name', 'Category', 'Price', 'GST Rate (%)', 'Current Stock', 'Low-Stock Threshold', 'Status'],
      ...products.map((p) => {
        const fmt = p.barcodeType || UpcBarcode.detectFormat(p.code) || 'UPC-A';
        const threshold = Number(p.lowStockThreshold) || state.settings.lowStockThreshold || 10;
        const status = p.stock <= 0 ? 'Out of Stock' : p.stock <= threshold ? 'Low Stock' : 'In Stock';
        return [p.id, fmt, p.code, p.name, p.category, Number(p.price || 0).toFixed(2), p.gstRate, p.stock, threshold, status];
      }),
    ];
  }

  function buildBillsCsvRows(bills) {
    return [
      ['Bill ID', 'Bill Number', 'Bill Type', 'Date & Time', 'Customer Name', 'Customer Mobile', 'Item Count', 'Subtotal', 'Item Discount', 'Extra Discount', 'Total Discount', 'Taxable Value', 'CGST', 'SGST', 'Total GST', 'Round Off', 'Grand Total', 'Payment Method', 'Payment Ref', 'Amount Paid', 'Balance Due', 'Change Due', 'Status', 'Cancelled At', 'Cancel Reason'],
      ...bills.map((b) => {
        const units = (b.items || []).reduce((acc, it) => acc + (Number(it.qty) || 0), 0);
        return [
          b.id,
          b.billNumber,
          b.billType,
          formatDateTime(b.createdAt),
          b.customerName || 'Walk-in Customer',
          b.customerPhone || '',
          units,
          Number(b.subtotal || 0).toFixed(2),
          Number(b.itemDiscountTotal || 0).toFixed(2),
          Number(b.extraDiscount || 0).toFixed(2),
          Number(b.totalDiscount || 0).toFixed(2),
          Number(b.taxableTotal || 0).toFixed(2),
          Number(b.cgst || 0).toFixed(2),
          Number(b.sgst || 0).toFixed(2),
          Number(b.gstTotal || 0).toFixed(2),
          Number(b.roundOff || 0).toFixed(2),
          Number(b.grandTotal || 0).toFixed(2),
          b.paymentMethod || '',
          b.paymentRef || '',
          Number(b.amountPaid || 0).toFixed(2),
          Number(b.balanceDue || 0).toFixed(2),
          Number(b.changeDue || 0).toFixed(2),
          b.status || 'COMPLETED',
          b.cancelledAt ? formatDateTime(b.cancelledAt) : '',
          b.cancelReason || '',
        ];
      }),
    ];
  }

  function buildBillItemsCsvRows(bills) {
    const rows = [
      ['Bill Number', 'Bill Date', 'Bill Status', 'Bill Type', 'Product Code', 'Product Name', 'Quantity', 'Unit Price', 'Discount (%)', 'Line Discount', 'Taxable Amount', 'GST Rate (%)', 'Line GST', 'Line Total'],
    ];
    bills.forEach((b) => {
      (b.items || []).forEach((it) => {
        rows.push([
          b.billNumber,
          formatDateTime(b.createdAt),
          b.status || 'COMPLETED',
          b.billType,
          it.code || '',
          it.name || '',
          it.qty,
          Number(it.price || 0).toFixed(2),
          Number(it.discountPct || 0),
          Number(it.lineDiscount || 0).toFixed(2),
          Number(it.lineTaxable || 0).toFixed(2),
          Number(it.gstRate || 0),
          Number(it.lineTax || 0).toFixed(2),
          Number(it.lineTotal || 0).toFixed(2),
        ]);
      });
    });
    return rows;
  }

  function buildCustomersCsvRows(customers) {
    return [
      ['Customer ID', 'Customer Name', 'Mobile Number', 'Last Visit'],
      ...customers.map((c) => [c.id, c.name, c.phone || '', c.lastVisit ? formatDateTime(c.lastVisit) : '']),
    ];
  }

  function buildMovementsCsvRows(movements) {
    return [
      ['Movement ID', 'Date & Time', 'Product Code', 'Product Name', 'Type', 'Quantity Change', 'Resulting Stock', 'Reference / Note'],
      ...movements.map((m) => [
        m.id,
        formatDateTime(m.date),
        m.productCode || '',
        m.productName || '',
        m.type || '',
        m.qtyChange,
        m.newStock,
        m.reference || '',
      ]),
    ];
  }

  function buildSettingsCsvRows(settings) {
    return [
      ['Setting Key', 'Value'],
      ['Shop Name', settings.shopName || ''],
      ['Address', settings.address || ''],
      ['Phone', settings.phone || ''],
      ['Email', settings.email || ''],
      ['GSTIN', settings.gstin || ''],
      ['Currency Symbol', settings.currency || '₹'],
      ['GST Invoice Prefix', settings.gstPrefix || 'INV'],
      ['Non-GST Prefix', settings.nonGstPrefix || 'BILL'],
      ['Default Low-Stock Threshold', settings.lowStockThreshold || 10],
      ['Default Print Width', settings.defaultPrintWidth || '80mm'],
      ['Receipt Footer Message', settings.footerMessage || ''],
    ];
  }

  function exportAllLocalDataToCsv() {
    const snap = getFreshLocalStorageSnapshot();
    const dateTag = toLocalDateKey(new Date());

    const sections = [
      ['=== SHOP SETTINGS (retail_settings) ===', buildSettingsCsvRows(snap.settings)],
      ['=== PRODUCTS & STOCK (retail_products) ===', buildProductsCsvRows(snap.products)],
      ['=== BILLS SUMMARY (retail_bills) ===', buildBillsCsvRows(snap.bills)],
      ['=== BILL LINE ITEMS (retail_bills.items) ===', buildBillItemsCsvRows(snap.bills)],
      ['=== CUSTOMERS (retail_customers) ===', buildCustomersCsvRows(snap.customers)],
      ['=== STOCK MOVEMENTS (retail_stock_movements) ===', buildMovementsCsvRows(snap.stockMovements)],
    ];

    const combinedCsv = sections
      .map(([title, rows]) => `${csvEscape(title)}\r\n${rowsToCsv(rows)}`)
      .join('\r\n\r\n');

    const filename = `retail-billing-all-data-${dateTag}.csv`;
    downloadCsv(combinedCsv, filename);
    showToast(`Converted all localStorage data to ${filename}`, 'success');
  }

  function exportDatasetCsv(datasetName, customList) {
    const snap = getFreshLocalStorageSnapshot();
    const dateTag = toLocalDateKey(new Date());
    let rows = [];
    let filename = '';

    if (datasetName === 'products') {
      const list = customList || snap.products;
      rows = buildProductsCsvRows(list);
      filename = `retail-products-${dateTag}.csv`;
    } else if (datasetName === 'bills') {
      const list = customList || snap.bills;
      rows = buildBillsCsvRows(list);
      filename = `retail-bills-${dateTag}.csv`;
    } else if (datasetName === 'billItems') {
      const list = customList || snap.bills;
      rows = buildBillItemsCsvRows(list);
      filename = `retail-bill-items-${dateTag}.csv`;
    } else if (datasetName === 'customers') {
      rows = buildCustomersCsvRows(snap.customers);
      filename = `retail-customers-${dateTag}.csv`;
    } else if (datasetName === 'movements') {
      const list = customList || snap.stockMovements;
      rows = buildMovementsCsvRows(list);
      filename = `retail-stock-movements-${dateTag}.csv`;
    } else if (datasetName === 'settings') {
      rows = buildSettingsCsvRows(snap.settings);
      filename = `retail-settings-${dateTag}.csv`;
    } else {
      return;
    }

    if (rows.length <= 1) {
      showToast(`No ${datasetName} records available to export.`, 'warning');
      return;
    }

    downloadCsv(rowsToCsv(rows), filename);
    showToast(`Exported ${filename}`, 'success');
  }

  function handleImportBackupFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ''));
        const check = StorageService.validateBackupPayload(parsed);
        if (!check.valid) {
          showToast(`Invalid backup file: ${check.error}`, 'error');
          return;
        }

        const n = check.normalized;
        showConfirmModal({
          title: 'Replace Current Data with Backup?',
          message: `Validated backup contains ${n.products.length} products, ${n.bills.length} bills, ${n.customers.length} customers, and ${n.stockMovements.length} stock movements. Replacing current localStorage data cannot be undone.`,
          confirmLabel: 'Import & Replace Data',
          danger: true,
          onConfirm: () => {
            state.products = n.products;
            state.bills = n.bills;
            state.customers = n.customers;
            state.stockMovements = n.stockMovements;
            state.settings = n.settings;
            persistAllState();
            resetBillDraft();
            renderActiveView();
            showToast('Backup restored successfully.', 'success');
          },
        });
      } catch (_err) {
        showToast('Selected file is not valid JSON.', 'error');
      }
    };
    reader.readAsText(file);
  }

  /* ========================================================================
     16. EVENT LISTENERS & KEYBOARD SHORTCUTS
     ======================================================================== */
  function bindEvents() {
    // Sidebar navigation
    document.getElementById('sidebar-nav').addEventListener('click', (e) => {
      const btn = e.target.closest('.nav-item');
      if (btn && btn.dataset.view) {
        switchView(btn.dataset.view);
      }
    });

    // Mobile sidebar toggle
    document.getElementById('mobile-menu-btn').addEventListener('click', () => {
      document.getElementById('sidebar').classList.toggle('open');
      document.getElementById('sidebar-backdrop').classList.toggle('hidden');
    });
    document.getElementById('sidebar-backdrop').addEventListener('click', () => {
      document.getElementById('sidebar').classList.remove('open');
      document.getElementById('sidebar-backdrop').classList.add('hidden');
    });

    // Topbar New Bill CTA
    document.getElementById('topbar-new-bill-btn').addEventListener('click', () => {
      switchView('billing');
      setTimeout(() => document.getElementById('bill-product-search').focus(), 40);
    });

    // Dashboard shortcuts & table actions
    document.getElementById('dash-view-all-bills').addEventListener('click', () => switchView('history'));
    document.getElementById('dash-manage-stock').addEventListener('click', () => switchView('products'));
    document.getElementById('dash-recent-bills-body').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action="view-receipt"]');
      if (btn) openReceiptModal(btn.dataset.id);
    });
    document.getElementById('dash-low-stock-body').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action="quick-restock"]');
      if (btn) openRestockModal(btn.dataset.id);
    });

    // POS: GST / Non-GST mode toggle
    document.getElementById('mode-gst-btn').addEventListener('click', () => {
      state.billDraft.billType = 'GST';
      renderBillingView();
    });
    document.getElementById('mode-nongst-btn').addEventListener('click', () => {
      state.billDraft.billType = 'NON_GST';
      renderBillingView();
    });

    // POS: Customer autocomplete auto-fills phone number when matched
    document.getElementById('bill-customer-name').addEventListener('change', (e) => {
      const val = e.target.value.trim().toLowerCase();
      const match = state.customers.find((c) => c.name.toLowerCase() === val);
      if (match && match.phone) {
        document.getElementById('bill-customer-phone').value = match.phone;
      }
    });

    // POS: Product Search input + keyboard nav
    const searchInput = document.getElementById('bill-product-search');
    const dropdown = document.getElementById('bill-search-dropdown');

    searchInput.addEventListener('input', (e) => renderSearchDropdown(e.target.value));
    searchInput.addEventListener('focus', (e) => {
      if (e.target.value.trim()) renderSearchDropdown(e.target.value);
    });
    searchInput.addEventListener('keydown', (e) => {
      if (dropdown.classList.contains('hidden')) return;
      const options = Array.from(dropdown.querySelectorAll('.search-option:not(.disabled)'));
      if (options.length === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.searchDropdownIndex = (state.searchDropdownIndex + 1) % options.length;
        options.forEach((opt, i) => opt.classList.toggle('focused', i === state.searchDropdownIndex));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.searchDropdownIndex = (state.searchDropdownIndex - 1 + options.length) % options.length;
        options.forEach((opt, i) => opt.classList.toggle('focused', i === state.searchDropdownIndex));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const chosen = options[Math.max(0, state.searchDropdownIndex)];
        if (chosen && chosen.dataset.productId) {
          const prod = state.products.find((p) => p.id === chosen.dataset.productId);
          if (addProductToBill(prod, 1)) {
            searchInput.value = '';
            dropdown.classList.add('hidden');
          }
        }
      } else if (e.key === 'Escape') {
        dropdown.classList.add('hidden');
      }
    });

    dropdown.addEventListener('click', (e) => {
      const opt = e.target.closest('.search-option');
      if (!opt || opt.classList.contains('disabled') || !opt.dataset.productId) return;
      const prod = state.products.find((p) => p.id === opt.dataset.productId);
      if (addProductToBill(prod, 1)) {
        searchInput.value = '';
        dropdown.classList.add('hidden');
        searchInput.focus();
      }
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.lookup-search-wrap')) {
        dropdown.classList.add('hidden');
      }
    });

    // POS: Barcode / SKU direct entry (USB barcode scanner compatible)
    const barcodeInput = document.getElementById('bill-barcode-input');
    const submitBarcode = () => {
      if (addProductByCode(barcodeInput.value)) {
        barcodeInput.value = '';
      }
      barcodeInput.focus();
    };
    barcodeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitBarcode();
      }
    });
    document.getElementById('bill-barcode-add-btn').addEventListener('click', submitBarcode);

    // POS: Camera QR Scanner modal
    document.getElementById('open-qr-scanner-btn').addEventListener('click', openQrScannerModal);
    document.getElementById('close-scanner-btn').addEventListener('click', () => {
      stopQrScanner().then(() => closeModal('scanner-modal'));
    });
    document.getElementById('scanner-manual-add-btn').addEventListener('click', () => {
      const code = document.getElementById('scanner-manual-input').value;
      if (addProductByCode(code)) {
        stopQrScanner().then(() => closeModal('scanner-modal'));
      }
    });
    document.getElementById('scanner-manual-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        document.getElementById('scanner-manual-add-btn').click();
      }
    });

    // POS: Cart table actions & inline edits
    const cartBody = document.getElementById('bill-cart-body');
    cartBody.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cart-action]');
      if (!btn) return;
      const idx = parseInt(btn.dataset.idx, 10);
      const item = state.billDraft.items[idx];
      if (!item) return;

      const prod = state.products.find((p) => p.id === item.productId);
      const maxStock = prod ? prod.stock : item.qty;

      if (btn.dataset.cartAction === 'inc') {
        if (item.qty + 1 > maxStock) {
          showLookupFeedback(`Maximum available stock (${maxStock}) reached for "${item.name}".`, 'error');
          return;
        }
        item.qty += 1;
        renderCartAndTotals();
      } else if (btn.dataset.cartAction === 'dec') {
        if (item.qty > 1) {
          item.qty -= 1;
          renderCartAndTotals();
        }
      } else if (btn.dataset.cartAction === 'remove') {
        state.billDraft.items.splice(idx, 1);
        renderCartAndTotals();
      }
    });

    cartBody.addEventListener('change', (e) => {
      const input = e.target.closest('[data-cart-field]');
      if (!input) return;
      const idx = parseInt(input.dataset.idx, 10);
      const field = input.dataset.cartField;
      const item = state.billDraft.items[idx];
      if (!item) return;

      if (field === 'qty') {
        const prod = state.products.find((p) => p.id === item.productId);
        const maxStock = prod ? prod.stock : 9999;
        let val = parseInt(input.value, 10);
        if (Number.isNaN(val) || val < 1) val = 1;
        if (val > maxStock) {
          showLookupFeedback(`Cannot exceed available stock (${maxStock}) for "${item.name}".`, 'error');
          val = maxStock;
        }
        item.qty = val;
      } else if (field === 'price') {
        item.price = Math.max(0, Number(input.value) || 0);
      } else if (field === 'discountPct') {
        item.discountPct = Math.min(100, Math.max(0, Number(input.value) || 0));
      } else if (field === 'gstRate') {
        item.gstRate = Math.min(100, Math.max(0, Number(input.value) || 0));
      }
      renderCartAndTotals();
    });

    document.getElementById('clear-bill-btn').addEventListener('click', () => {
      if (state.billDraft.items.length === 0) return;
      showConfirmModal({
        title: 'Clear Current Bill?',
        message: 'Remove all items from this draft bill?',
        confirmLabel: 'Clear Bill',
        danger: true,
        onConfirm: () => resetBillDraft(),
      });
    });

    // POS: Extra Discount & Payment
    document.getElementById('bill-extra-discount').addEventListener('input', (e) => {
      state.billDraft.extraDiscount = Math.max(0, Number(e.target.value) || 0);
      renderCartAndTotals();
    });

    document.getElementById('payment-method-group').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-method]');
      if (!btn) return;
      state.billDraft.paymentMethod = btn.dataset.method;
      renderBillingView();
    });

    document.getElementById('bill-amount-paid').addEventListener('input', (e) => {
      state.billDraft.manualPaidEdited = true;
      state.billDraft.amountPaid = e.target.value;
      renderCartAndTotals();
    });

    document.getElementById('exact-amount-btn').addEventListener('click', () => {
      const totals = calculateBillTotals();
      state.billDraft.manualPaidEdited = false;
      state.billDraft.amountPaid = totals.grandTotal.toFixed(2);
      document.getElementById('bill-amount-paid').value = state.billDraft.amountPaid;
      renderCartAndTotals();
    });

    document.getElementById('quick-cash-row').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cash]');
      if (!btn) return;
      const addVal = Number(btn.dataset.cash) || 0;
      const current = Number(document.getElementById('bill-amount-paid').value) || 0;
      const next = round2(current + addVal);
      state.billDraft.manualPaidEdited = true;
      state.billDraft.amountPaid = next.toFixed(2);
      document.getElementById('bill-amount-paid').value = state.billDraft.amountPaid;
      renderCartAndTotals();
    });

    document.getElementById('complete-bill-btn').addEventListener('click', completeAndSaveBill);

    // Products & Stock Management
    document.getElementById('tab-inventory-list').addEventListener('click', () => {
      state.activeProductSubtab = 'inventory';
      renderProductsView();
    });
    document.getElementById('tab-stock-movements').addEventListener('click', () => {
      state.activeProductSubtab = 'movements';
      renderProductsView();
    });
    document.getElementById('open-add-product-btn').addEventListener('click', () => openProductModal(null));
    document.getElementById('open-all-barcodes-btn').addEventListener('click', openAllBarcodesModal);
    document.getElementById('export-products-csv-btn').addEventListener('click', () => {
      exportDatasetCsv(state.activeProductSubtab === 'movements' ? 'movements' : 'products');
    });
    document.getElementById('prod-barcode-type').addEventListener('change', () => {
      syncProductCodeInputMeta();
      const targetType = document.getElementById('prod-barcode-type').value === 'UPC-E' ? 'UPC-E' : 'UPC-A';
      document.getElementById('prod-code').value = UpcBarcode.generateUnique(
        targetType,
        state.products.map((p) => p.code),
        state.products.length + 1
      );
    });
    document.getElementById('gen-sku-btn').addEventListener('click', () => {
      const targetType = document.getElementById('prod-barcode-type').value === 'UPC-E' ? 'UPC-E' : 'UPC-A';
      document.getElementById('prod-code').value = UpcBarcode.generateUnique(
        targetType,
        state.products.map((p) => p.code),
        state.products.length + Math.floor(Math.random() * 50) + 1
      );
    });

    // Single Product UPC Barcode Label controls
    document.getElementById('download-single-barcode-svg-btn').addEventListener('click', () => {
      if (state.currentBarcodeProductId) downloadSingleBarcodeSvg(state.currentBarcodeProductId);
    });
    document.getElementById('download-single-barcode-png-btn').addEventListener('click', () => {
      if (state.currentBarcodeProductId) downloadSingleBarcodePng(state.currentBarcodeProductId);
    });
    document.getElementById('print-single-barcode-btn').addEventListener('click', () => {
      const p = state.products.find((item) => item.id === state.currentBarcodeProductId);
      if (p) printBarcodeLabels([p]);
      else showToast('No product selected to print.', 'warning');
    });

    // All Products UPC Barcodes Sheet controls
    document.getElementById('download-all-barcodes-png-btn').addEventListener('click', downloadAllBarcodesPngSheet);
    document.getElementById('download-all-barcodes-html-btn').addEventListener('click', downloadAllBarcodesHtmlSheet);
    document.getElementById('download-all-barcodes-csv-btn').addEventListener('click', () => exportDatasetCsv('products'));
    document.getElementById('print-all-barcodes-btn').addEventListener('click', () => printBarcodeLabels(state.products));
    document.getElementById('bulk-upc-convert-group').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-convert-upc]');
      if (btn) convertAllProductsUpcFormat(btn.dataset.convertUpc);
    });
    document.getElementById('product-form').addEventListener('submit', saveProductFromForm);
    document.getElementById('restock-form').addEventListener('submit', saveRestockForm);

    document.getElementById('prod-search-input').addEventListener('input', renderProductsTable);
    document.getElementById('prod-category-filter').addEventListener('change', renderProductsTable);
    document.getElementById('prod-stock-filter').addEventListener('change', renderProductsTable);
    document.getElementById('move-search-input').addEventListener('input', renderMovementsTable);
    document.getElementById('move-type-filter').addEventListener('change', renderMovementsTable);

    document.getElementById('products-table-body').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-prod-action]');
      if (!btn) return;
      const action = btn.dataset.prodAction;
      const id = btn.dataset.id;
      if (action === 'edit') openProductModal(id);
      else if (action === 'restock') openRestockModal(id);
      else if (action === 'qr') openProductQrModal(id);
      else if (action === 'delete') confirmDeleteProduct(id);
    });

    // Bill History
    ['hist-search-input', 'hist-date-from', 'hist-date-to', 'hist-type-filter', 'hist-status-filter'].forEach((id) => {
      const el = document.getElementById(id);
      el.addEventListener(id === 'hist-search-input' ? 'input' : 'change', renderHistoryView);
    });
    document.getElementById('hist-reset-filters').addEventListener('click', () => {
      document.getElementById('hist-search-input').value = '';
      document.getElementById('hist-date-from').value = '';
      document.getElementById('hist-date-to').value = '';
      document.getElementById('hist-type-filter').value = '';
      document.getElementById('hist-status-filter').value = '';
      renderHistoryView();
    });
    document.getElementById('export-history-csv-btn').addEventListener('click', () => {
      const q = document.getElementById('hist-search-input').value.trim().toLowerCase();
      const fromDate = document.getElementById('hist-date-from').value;
      const toDate = document.getElementById('hist-date-to').value;
      const typeFilter = document.getElementById('hist-type-filter').value;
      const statusFilter = document.getElementById('hist-status-filter').value;

      const filteredBills = [...state.bills]
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .filter((b) => {
          if (q) {
            const hay = `${b.billNumber} ${b.customerName} ${b.customerPhone}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          const dateKey = toLocalDateKey(b.createdAt);
          if (fromDate && dateKey < fromDate) return false;
          if (toDate && dateKey > toDate) return false;
          if (typeFilter && b.billType !== typeFilter) return false;
          if (statusFilter && b.status !== statusFilter) return false;
          return true;
        });

      exportDatasetCsv('bills', filteredBills);
    });
    document.getElementById('history-table-body').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-hist-action]');
      if (!btn) return;
      if (btn.dataset.histAction === 'receipt') openReceiptModal(btn.dataset.id);
      else if (btn.dataset.histAction === 'cancel') confirmCancelBill(btn.dataset.id);
    });

    // Reports
    document.getElementById('rep-tab-daily').addEventListener('click', () => {
      state.activeReportTab = 'daily';
      renderReportsView();
    });
    document.getElementById('rep-tab-monthly').addEventListener('click', () => {
      state.activeReportTab = 'monthly';
      renderReportsView();
    });
    document.getElementById('rep-month-picker').addEventListener('change', renderReportsView);
    document.getElementById('export-report-csv-btn').addEventListener('click', exportReportCsv);

    // Single Monthly Daily CSV & Auto Month-End Download controls
    document.getElementById('auto-month-end-toggle').addEventListener('change', (e) => {
      state.settings.autoMonthEndCsv = Boolean(e.target.checked);
      StorageService.save(STORAGE_KEYS.SETTINGS, state.settings);
      const selectedMonth = document.getElementById('rep-month-picker').value || toLocalMonthKey(new Date());
      renderMonthlyDailyCsvPanel(state.activeReportTab === 'daily' ? selectedMonth : toLocalMonthKey(new Date()));
      showToast(
        state.settings.autoMonthEndCsv
          ? 'Automatic month-end CSV download enabled.'
          : 'Automatic month-end CSV download paused.',
        'info'
      );
      if (state.settings.autoMonthEndCsv) {
        checkAndTriggerMonthEndAutoDownload(false);
      }
    });

    document.getElementById('add-today-daily-csv-btn').addEventListener('click', () => {
      const currentMonthKey = toLocalMonthKey(new Date());
      const entry = syncMonthlyDailyCsvArchive(currentMonthKey);
      const selectedMonth = document.getElementById('rep-month-picker').value || currentMonthKey;
      renderMonthlyDailyCsvPanel(state.activeReportTab === 'daily' ? selectedMonth : currentMonthKey);
      showToast(
        `Today's daily report (${toLocalDateKey(new Date())}) added to ${entry.filename} (${entry.daysLogged} day${entry.daysLogged === 1 ? '' : 's'} total).`,
        'success'
      );
    });

    document.getElementById('download-monthly-daily-csv-btn').addEventListener('click', () => {
      const selectedMonth = document.getElementById('rep-month-picker').value || toLocalMonthKey(new Date());
      const targetMonth = state.activeReportTab === 'daily' ? selectedMonth : toLocalMonthKey(new Date());
      const entry = downloadMonthlyDailyCsv(targetMonth, false);
      showToast(`Downloaded ${entry.filename}`, 'success');
    });

    document.getElementById('test-month-end-download-btn').addEventListener('click', () => {
      checkAndTriggerMonthEndAutoDownload(true);
    });

    // Receipt Modal controls
    document.getElementById('receipt-width-group').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-width]');
      if (!btn) return;
      state.currentReceiptWidth = btn.dataset.width;
      renderReceiptPreview();
    });
    document.getElementById('print-receipt-btn').addEventListener('click', printCurrentReceipt);

    // Settings & Backup
    document.getElementById('settings-form').addEventListener('submit', saveSettingsForm);
    document.getElementById('export-backup-btn').addEventListener('click', exportJsonBackup);
    document.getElementById('export-all-csv-btn').addEventListener('click', exportAllLocalDataToCsv);
    document.getElementById('settings-monthly-daily-csv-btn').addEventListener('click', () => {
      const entry = downloadMonthlyDailyCsv(toLocalMonthKey(new Date()), false);
      showToast(`Downloaded ${entry.filename}`, 'success');
    });
    document.getElementById('csv-dataset-buttons').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-csv-export]');
      if (btn) exportDatasetCsv(btn.dataset.csvExport);
    });
    document.getElementById('import-backup-input').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) handleImportBackupFile(file);
      e.target.value = '';
    });

    document.getElementById('load-sample-data-btn').addEventListener('click', () => {
      showConfirmModal({
        title: 'Restore Sample Test Data?',
        message: 'This will replace all current products, bills, customers, settings, and stock movements with the default sample dataset for testing.',
        confirmLabel: 'Restore Sample Data',
        danger: true,
        onConfirm: () => {
          const sample = createSampleDataset();
          state.products = sample.products;
          state.bills = sample.bills;
          state.customers = sample.customers;
          state.stockMovements = sample.stockMovements;
          state.settings = sample.settings;
          state.monthlyCsvArchive = {};
          persistAllState();
          resetBillDraft();
          renderActiveView();
          showToast('Sample test data restored.', 'success');
        },
      });
    });

    document.getElementById('clear-all-data-btn').addEventListener('click', () => {
      showConfirmModal({
        title: 'Clear All Local Data?',
        message: 'Permanently erase all products, bills, customers, and stock history from browser localStorage? Export a JSON backup first if you want to keep your records.',
        confirmLabel: 'Clear Everything',
        danger: true,
        onConfirm: () => {
          state.products = [];
          state.bills = [];
          state.customers = [];
          state.stockMovements = [];
          state.monthlyCsvArchive = {};
          state.settings = StorageService.clone(DEFAULT_SETTINGS);
          persistAllState();
          resetBillDraft();
          renderActiveView();
          showToast('All local data cleared.', 'warning');
        },
      });
    });

    // Generic modal close triggers
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });

    // Confirmation modal buttons
    const closeConfirm = () => {
      state.confirmCallback = null;
      closeModal('confirm-modal');
    };
    document.getElementById('confirm-cancel-btn').addEventListener('click', closeConfirm);
    document.getElementById('confirm-close-x').addEventListener('click', closeConfirm);
    document.getElementById('confirm-ok-btn').addEventListener('click', () => {
      const cb = state.confirmCallback;
      const reason = document.getElementById('confirm-reason-input').value.trim();
      closeConfirm();
      if (typeof cb === 'function') cb(reason);
    });

    // Global Keyboard Shortcuts (NOVA POS-friendly)
    const dismissOverlaysForShortcut = () => {
      if (!document.getElementById('scanner-modal').classList.contains('hidden')) {
        stopQrScanner().then(() => closeModal('scanner-modal'));
      }
      ['product-modal', 'restock-modal', 'product-qr-modal', 'all-barcodes-modal', 'receipt-modal', 'confirm-modal'].forEach(closeModal);
      dropdown.classList.add('hidden');
    };

    const focusSearchForCurrentView = () => {
      let targetInput = null;
      if (state.activeView === 'billing') {
        targetInput = document.getElementById('bill-product-search');
      } else if (state.activeView === 'products') {
        targetInput =
          state.activeProductSubtab === 'movements'
            ? document.getElementById('move-search-input')
            : document.getElementById('prod-search-input');
      } else if (state.activeView === 'history') {
        targetInput = document.getElementById('hist-search-input');
      } else {
        switchView('billing');
        targetInput = document.getElementById('bill-product-search');
      }
      if (targetInput) {
        targetInput.focus();
        if (typeof targetInput.select === 'function') targetInput.select();
      }
    };

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        dismissOverlaysForShortcut();
        return;
      }

      const mod = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
      const lowerKey = typeof e.key === 'string' ? e.key.toLowerCase() : '';

      if (mod && lowerKey === 'b') {
        e.preventDefault();
        dismissOverlaysForShortcut();
        if (state.activeView !== 'billing') switchView('billing');
        const searchEl = document.getElementById('bill-product-search');
        if (searchEl) {
          searchEl.focus();
          searchEl.select();
        }
        return;
      }

      if (mod && lowerKey === 'p') {
        e.preventDefault();
        dismissOverlaysForShortcut();
        if (state.activeView !== 'products') switchView('products');
        const prodSearch =
          state.activeProductSubtab === 'movements'
            ? document.getElementById('move-search-input')
            : document.getElementById('prod-search-input');
        if (prodSearch) {
          prodSearch.focus();
          prodSearch.select();
        }
        return;
      }

      if (mod && lowerKey === 's') {
        e.preventDefault();
        dismissOverlaysForShortcut();
        focusSearchForCurrentView();
        return;
      }

      if (e.key === 'F2') {
        e.preventDefault();
        dismissOverlaysForShortcut();
        if (state.activeView !== 'billing') switchView('billing');
        document.getElementById('bill-product-search').focus();
      } else if (e.key === 'F4') {
        e.preventDefault();
        dismissOverlaysForShortcut();
        if (state.activeView !== 'billing') switchView('billing');
        document.getElementById('bill-barcode-input').focus();
      } else if (e.key === 'F8') {
        if (state.activeView === 'billing') {
          e.preventDefault();
          completeAndSaveBill();
        }
      }
    });
  }

  /* ========================================================================
     17. INITIALIZATION
     ======================================================================== */
  function init() {
    loadAllState();
    bindEvents();
    updateClocks();
    setInterval(() => {
      updateClocks();
      checkAndTriggerMonthEndAutoDownload(false);
    }, 15000);
    document.getElementById('rep-month-picker').value = toLocalMonthKey(new Date());
    renderActiveView();
    // Automatically download the monthly daily-report CSV on the last day of the month (or catch up prior month)
    setTimeout(() => checkAndTriggerMonthEndAutoDownload(false), 600);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
