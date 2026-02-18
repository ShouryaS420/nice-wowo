// utils/dateKey.js
export const toDateKeyIST = (d = new Date()) => {
    // ✅ Stable YYYY-MM-DD in Asia/Kolkata without moment/dayjs
    const dt = new Date(d);
    const utc = dt.getTime() + dt.getTimezoneOffset() * 60000;
    const ist = new Date(utc + 5.5 * 60 * 60000);
    const y = ist.getFullYear();
    const m = String(ist.getMonth() + 1).padStart(2, "0");
    const day = String(ist.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
};

export const yesterdayKeyIST = () => {
    const now = new Date();
    now.setDate(now.getDate() - 1);
    return toDateKeyIST(now);
};