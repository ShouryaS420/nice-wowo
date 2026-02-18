// models/WorkerReferral.js
import mongoose from "mongoose";
const { Schema } = mongoose;

/**
 * WorkerReferral (A -> B)
 * A = referrerWorkerId (vendor-users)
 * B first identified by referredMobile; later linked to referredWorkerId (vendor-users)
 *
 * Status lifecycle:
 * INVITED -> ONBOARDED -> TRACKING -> ACTIVE -> INACTIVE
 */
const WorkerReferralSchema = new Schema(
    {
        referrerWorkerId: {
            type: Schema.Types.ObjectId,
            ref: "vendor-users",
            required: true,
            index: true,
        },

        // B (join key for attribution on onboarding)
        referredMobile: { type: String, required: true, index: true }, // 10 digits normalized
        referredName: { type: String, default: "" },

        // Filled once B exists in our system
        referredWorkerId: {
            type: Schema.Types.ObjectId,
            ref: "vendor-users",
            default: null,
            index: true,
        },

        status: {
            type: String,
            enum: ["INVITED", "ONBOARDED", "TRACKING", "ACTIVE", "INACTIVE"],
            default: "INVITED",
            index: true,
        },

        // Journey timestamps
        invitedAt: { type: Date, default: null },
        // ✅ NEW: mark first login/install-equivalent moment
        appInstalledAt: { type: Date, default: null },
        onboardingAt: { type: Date, default: null },
        trackingStartedAt: { type: Date, default: null },
        activatedAt: { type: Date, default: null },
        deactivatedAt: { type: Date, default: null },

        // Policy snapshot (audit-safe if policy changes later)
        policy: {
            activationWorkingDays: { type: Number, default: 25 },
            perDayRate: { type: Number, default: 35 },
            capPerDay: { type: Number, default: 595 },
        },

        // Lightweight counters (cron can also compute)
        stats: {
            workingDaysCount: { type: Number, default: 0 }, // B work days counted
            lifetimeEarned: { type: Number, default: 0 }, // sum of finalAmount from ledger
            lastEarnedDateKey: { type: String, default: "" }, // YYYY-MM-DD
        },

        // Admin controls
        flags: {
            blocked: { type: Boolean, default: false },
            blockReason: { type: String, default: "" },
        },

        // SMS / reminder metadata
        inviteMeta: {
            smsProvider: { type: String, default: "" },
            smsMessageId: { type: String, default: "" },
            lastReminderAt: { type: Date, default: null },
        },
    },
    { timestamps: true }
);

// Prevent duplicate invites from same A to same mobile
WorkerReferralSchema.index({ referrerWorkerId: 1, referredMobile: 1 }, { unique: true });

// Common listing patterns
WorkerReferralSchema.index({ referrerWorkerId: 1, status: 1, createdAt: -1 });
WorkerReferralSchema.index({ referredMobile: 1, status: 1, createdAt: -1 });

export default mongoose.model("WorkerReferral", WorkerReferralSchema);