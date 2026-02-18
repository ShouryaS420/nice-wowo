import mongoose from "mongoose";

const PointSchema = new mongoose.Schema(
    {
        lat: Number,
        lng: Number,
        accuracyM: Number,

        locationId: { type: mongoose.Schema.Types.ObjectId, ref: "AttendanceLocation" },
        distanceM: Number,
        radiusM: Number,
        withinRange: Boolean,

        source: { type: String, default: "MOBILE" },
    },
    { _id: false }
);

const SwitchLogSchema = new mongoose.Schema(
    {
        at: { type: Date, required: true },

        fromLocationId: { type: mongoose.Schema.Types.ObjectId, ref: "AttendanceLocation", default: null },
        toLocationId: { type: mongoose.Schema.Types.ObjectId, ref: "AttendanceLocation", required: true },

        selfieUrl: { type: String, default: "" },

        point: { type: PointSchema, default: null },
    },
    { _id: false }
);

const AttendanceSessionSchema = new mongoose.Schema(
    {
        vendorId: { type: mongoose.Schema.Types.ObjectId, ref: "vendor-users", required: true, index: true },
        dateKey: { type: String, required: true, index: true }, // YYYY-MM-DD (IST)

        sessionNo: { type: Number, required: true },

        checkInAt: { type: Date },
        checkOutAt: { type: Date },

        checkIn: { type: PointSchema, default: null },
        checkOut: { type: PointSchema, default: null },

        // Selected / active location for this open session (PLOT or SITE)
        activeLocationId: { type: mongoose.Schema.Types.ObjectId, ref: "AttendanceLocation", default: null },
        // If active location is a plot, store the parent gated-community id (for Rule B checkout)
        activeCommunityId: { type: mongoose.Schema.Types.ObjectId, ref: "AttendanceLocation", default: null },

        // Selfies
        checkInSelfieUrl: { type: String, default: "" },
        checkOutSelfieUrl: { type: String, default: "" },

        // Switch audit trail
        switchLogs: { type: [SwitchLogSchema], default: [] },

        durationMins: { type: Number, default: 0 },

        shift: {
            type: {
                type: String, // "SHIFT_07_19" | "SHIFT_10_18"
                default: null,
            },
            startHHMM: { type: String, default: null },      // "07:00"
            endHHMM: { type: String, default: null },        // "19:00"
            lunchStartHHMM: { type: String, default: null }, // "13:00"
            lunchEndHHMM: { type: String, default: null },   // "14:00"

            // snapshot grace policy used at that time
            graceInEarlyMins: { type: Number, default: null },
            graceInLateMins: { type: Number, default: null },
            graceOutLateMins: { type: Number, default: null },
        },

        checkoutType: {
            type: String,
            enum: ["NORMAL", "EMERGENCY"],
            default: "NORMAL",
        },

        emergency: {
            requested: { type: Boolean, default: false },
            reason: { type: String, default: "" },
            requestedAt: { type: Date, default: null },
        },

        approval: {
            status: {
                type: String,
                enum: ["NONE", "PENDING", "APPROVED", "REJECTED"],
                default: "NONE",
            },
            by: { type: mongoose.Schema.Types.ObjectId, ref: "vendor-users", default: null }, // supervisor/admin user id
            at: { type: Date, default: null },
            note: { type: String, default: "" },
        },

        workMins: { type: Number, default: 0 },        // final computed work minutes (minus lunch if applied)
        breakMins: { type: Number, default: 0 },       // optional if you want
        dayStatus: {
            type: String,
            enum: ["PENDING", "FULL", "HALF", "ABSENT"],
            default: "PENDING",
        },

        flags: { type: [String], default: [] },

        status: {
            type: String,
            enum: ["OPEN", "CLOSED", "AUTO_CLOSED"],
            default: "OPEN",
            index: true,
        },
    },
    { timestamps: true }
);

AttendanceSessionSchema.index({ vendorId: 1, dateKey: 1, sessionNo: 1 }, { unique: true });
AttendanceSessionSchema.index({ vendorId: 1, dateKey: 1, status: 1 });
AttendanceSessionSchema.index({ "approval.status": 1, dateKey: 1 });
AttendanceSessionSchema.index({ checkInAt: -1 });

export default mongoose.model("AttendanceSession", AttendanceSessionSchema);
