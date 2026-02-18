// models/WorkerReferralDailyLedger.js
import mongoose from "mongoose";
const { Schema } = mongoose;

/**
 * One row per referral per day.
 * dateKey matches WorkerWorkDay.dateKey (YYYY-MM-DD).
 */
const WorkerReferralDailyLedgerSchema = new Schema(
    {
        referralId: {
            type: Schema.Types.ObjectId,
            ref: "WorkerReferral",
            required: true,
            index: true,
        },
        referrerWorkerId: {
            type: Schema.Types.ObjectId,
            ref: "vendor-users",
            required: true,
            index: true,
        },
        referredWorkerId: {
            type: Schema.Types.ObjectId,
            ref: "vendor-users",
            default: null,
            index: true,
        },

        dateKey: { type: String, required: true, index: true }, // YYYY-MM-DD

        eligible: { type: Boolean, default: false },
        reasonCode: {
            type: String,
            enum: [
                "ELIGIBLE",
                "REFERRAL_NOT_ACTIVE",
                "REFERRER_ABSENT",
                "REFERRED_ABSENT",
                "REFERRER_SAFETY_FAIL",
                "REFERRED_SAFETY_FAIL",
                "BLOCKED",
                "UNKNOWN",
            ],
            default: "UNKNOWN",
        },
        reasonText: { type: String, default: "" },

        // Amount calc
        baseRate: { type: Number, default: 35 },
        baseAmount: { type: Number, default: 0 }, // baseRate or 0
        capPerDay: { type: Number, default: 595 }, // cap is applied per referrer across referrals
        capApplied: { type: Boolean, default: false },

        // Final credited amount for this referral on this day (after cap allocation)
        finalAmount: { type: Number, default: 0 },

        // Attendance/safety snapshot for audit/debug
        snapshot: {
            referrerOutcome: { type: String, default: "" }, // A_FULL / C_FULL / ABSENT
            referredOutcome: { type: String, default: "" },
            referrerSafetyCompliant: { type: Boolean, default: true },
            referredSafetyCompliant: { type: Boolean, default: true },
        },
    },
    { timestamps: true }
);

// One ledger row per referral per day
WorkerReferralDailyLedgerSchema.index({ referralId: 1, dateKey: 1 }, { unique: true });

// Helpful queries
WorkerReferralDailyLedgerSchema.index({ referrerWorkerId: 1, dateKey: -1 });
WorkerReferralDailyLedgerSchema.index({ referrerWorkerId: 1, eligible: 1, dateKey: -1 });

export default mongoose.model("WorkerReferralDailyLedger", WorkerReferralDailyLedgerSchema);