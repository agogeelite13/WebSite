/**
 * AGOGE ELITE — Shared Safe Utilities
 * XSS escaping, currency formatting, idempotency keys, and on-demand CSV export.
 */

export const escapeHTML = (value) => {
    if (value === null || value === undefined) return '';
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
};

export const formatEUR = (value) => {
    const num = Number(value);
    return (Number.isFinite(num) ? num : 0).toFixed(2) + ' €';
};

export const createIdempotencyKey = (prefix = 'op') => {
    const rand = (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    return `${prefix}_${rand}`;
};

export const buildCSV = (headers, rows) => {
    const escapeCell = (cell) => {
        const str = cell === null || cell === undefined ? '' : String(cell);
        const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
        return `"${safe.replace(/"/g, '""')}"`;
    };
    const headerLine = headers.map(escapeCell).join(';');
    const dataLines = rows.map(row => row.map(escapeCell).join(';'));
    return '\uFEFF' + [headerLine, ...dataLines].join('\r\n');
};

export const downloadCSV = (filename, headers, rows) => {
    if (typeof document === 'undefined') return false;
    const csv = buildCSV(headers, rows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
};
