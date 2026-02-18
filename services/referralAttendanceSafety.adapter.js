// services/referralAttendanceSafety.adapter.js
import AttendanceSession from "../models/AttendanceSession.js";

/**
 * ✅ Present rule (robust):
 * - dayStatus FULL/HALF => present
 * - dayStatus ABSENT => absent
 * - PENDING => treat as not-final (present=false unless checkInAt exists)
 *
 * ✅ Safety rule:
 * - You don't have safety in AttendanceSession currently
 * - So: safetyOk = true for now, unless you later add a safety flag in session.flags
 *   (We keep hook: if flags includes "SAFETY_FAIL" then false)
 */

function isPresentFromDayStatus(dayStatus) {
    const s = String(dayStatus || "").toUpperCase();
    if (s === "FULL" || s === "HALF") return true;
    if (s === "ABSENT") return false;
    return null; // unknown
}

function safetyOkFromFlags(flags) {
    const arr = Array.isArray(flags) ? flags.map((x) => String(x || "").toUpperCase()) : [];
    // ✅ later you can standardize flags, for now keep hook
    if (arr.includes("SAFETY_FAIL") || arr.includes("SAFETY_NOT_OK") || arr.includes("INCIDENT")) return false;
    return true;
}

export async function getDailyEligibilitySignals({ workerId, dateKey }) {
    if (!workerId || !dateKey) return { present: false, outcome: "", safetyOk: true };

    // We consider the day by dateKey (IST) and vendorId = workerId
    // Use the latest closed/auto_closed session of the day as "final"
    const session = await AttendanceSession.findOne({
        vendorId: workerId,
        dateKey,
    })
        .sort({ sessionNo: -1 })
        .lean();

    if (!session) {
        return { present: false, outcome: "ABSENT", safetyOk: true };
    }

    const presentFromStatus = isPresentFromDayStatus(session.dayStatus);
    const present =
        presentFromStatus !== null
            ? presentFromStatus
            : !!session.checkInAt; // fallback if pending but checkIn happened

    const outcome = present ? String(session.dayStatus || "PRESENT") : "ABSENT";
    const safetyOk = safetyOkFromFlags(session.flags);

    return { present, outcome, safetyOk };
}

/**
 * Counts "working days" for a worker upto (inclusive) uptoDateKey.
 * Working day = any day where dayStatus FULL/HALF.
 *
 * IMPORTANT:
 * - This counts distinct dateKeys (per day), not sessions.
 * - Uses AttendanceSession itself as truth (since you already store dateKey).
 */
export async function countWorkingDays({ workerId, uptoDateKey }) {
    if (!workerId || !uptoDateKey) return 0;

    // Aggregate per dateKey for that worker upto date.
    // A day counts if ANY session that day has dayStatus FULL/HALF.
    const rows = await AttendanceSession.aggregate([
        {
            $match: {
                vendorId: workerId,
                dateKey: { $lte: uptoDateKey },
            },
        },
        {
            $group: {
                _id: "$dateKey",
                hasFull: { $max: { $cond: [{ $eq: ["$dayStatus", "FULL"] }, 1, 0] } },
                hasHalf: { $max: { $cond: [{ $eq: ["$dayStatus", "HALF"] }, 1, 0] } },
            },
        },
        {
            $project: {
                working: { $or: [{ $eq: ["$hasFull", 1] }, { $eq: ["$hasHalf", 1] }] },
            },
        },
        { $match: { working: true } },
        { $count: "count" },
    ]);

    return Number(rows?.[0]?.count || 0);
}