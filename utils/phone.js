// utils/phone.js
export const normalizePhone10 = (v) => {
    const digits = String(v || "").replace(/[^\d]/g, "");
    // Accept +91 / 91 prefix
    if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
    if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
    if (digits.length === 10) return digits;
    // If longer (copied number), take last 10 (common in India)
    if (digits.length > 10) return digits.slice(-10);
    return "";
};