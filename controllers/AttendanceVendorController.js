// controllers/AttendanceVendorController.js
import mongoose from "mongoose";
import AttendanceLocation from "../models/AttendanceLocation.js";
import AttendanceSession from "../models/AttendanceSession.js";
import VendorUsers from "../models/VendorUsers.js";
import { haversineMeters, toDateKey } from "../utils/geo.js";
import { upsertWorkerWorkDayFromAttendance } from "../services/workerWorkDayService.js";

/**
 * Phase 3 (Emergency Checkout + Supervisor Approval)
 *
 * ✅ Keep Phase 2 windows:
 *    - SHIFT_07_19 check-in: 06:00 → 07:45
 *    - SHIFT_10_18 check-in: 09:00 → 09:45
 *    - NORMAL checkout window: end → end+10
 *
 * ✅ Add Emergency Checkout:
 *    - worker can request early checkout any time AFTER check-in
 *    - marks checkoutType=EMERGENCY, emergency.requested=true
 *    - if policy requires approval => approval.status=PENDING
 *    - supervisor/admin approves/rejects later
 *
 * ✅ Add endpoints:
 *    - POST /vendor/attendance/checkout/emergency
 *    - GET  /vendor/attendance/emergency/pending   (for supervisor dashboard)
 *    - POST /vendor/attendance/emergency/decision  (approve/reject)
 *
 * Notes:
 * - Phase 3 does NOT change switch-site rules.
 * - For payroll/day status: we set dayStatus=HALF when emergency is approved (as you requested).
 */

// ------------------
// helpers
// ------------------
const num = (v) => {
    const n = typeof v === "string" ? Number(v.trim()) : Number(v);
    return Number.isFinite(n) ? n : null;
};

const minutesFromHHMM = (hhmm) => {
    if (!hhmm) return null;
    const [h, m] = String(hhmm).split(":").map((x) => parseInt(x, 10));
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m;
};

const minutesNowIST = () => {
    const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Kolkata",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
    }).formatToParts(new Date());

    const h = Number(parts.find((p) => p.type === "hour")?.value);
    const m = Number(parts.find((p) => p.type === "minute")?.value);

    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m;
};

const pad2 = (n) => String(n).padStart(2, "0");

const hhmmFromMinutes = (mins) => {
    if (mins == null) return null;
    let m = mins % (24 * 60);
    if (m < 0) m += 24 * 60;
    const h = Math.floor(m / 60);
    const mm = m % 60;
    return `${pad2(h)}:${pad2(mm)}`;
};

const isNowWithinWindow = (nowMins, win) => {
    if (nowMins == null || !win) return false;
    return nowMins >= win.openMins && nowMins <= win.closeMins;
};

const windowText = (win) => {
    if (!win) return "";
    return `${win.openHHMM}–${win.closeHHMM}`;
};

const pushFlag = (flags, f) => {
    if (!f) return flags;
    if (!flags.includes(f)) flags.push(f);
    return flags;
};

const pointInPolygon = (lat, lng, polygon = []) => {
    if (!Array.isArray(polygon) || polygon.length < 3) return false;

    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const xi = Number(polygon[i].lat);
        const yi = Number(polygon[i].lng);
        const xj = Number(polygon[j].lat);
        const yj = Number(polygon[j].lng);

        const intersect =
            yi > lng !== yj > lng && lat < ((xj - xi) * (lng - yi)) / (yj - yi + 0.0) + xi;

        if (intersect) inside = !inside;
    }
    return inside;
};

const withinLocationRadius = ({ lat, lng, loc }) => {
    const lLat = num(loc?.lat);
    const lLng = num(loc?.lng);
    const radiusM = num(loc?.radiusM) ?? 150;

    if (lLat == null || lLng == null) return { distanceM: null, radiusM, within: false };

    const distanceM = haversineMeters(lat, lng, lLat, lLng);
    return { distanceM, radiusM, within: distanceM <= radiusM };
};

// ------------------
// Phase 2 shift master + windows
// ------------------
const SHIFT_MASTER = {
    SHIFT_07_19: { startHHMM: "07:00", endHHMM: "19:00" },
    SHIFT_10_18: { startHHMM: "10:00", endHHMM: "18:00" },
};

function resolveShiftForVendor(vendor) {
    const type = vendor?.payroll?.shiftType || "SHIFT_10_18";
    const base = SHIFT_MASTER[type] || SHIFT_MASTER.SHIFT_10_18;

    const lunchStartHHMM = vendor?.payroll?.lunchStart || "13:00";
    const lunchEndHHMM = vendor?.payroll?.lunchEnd || "14:00";

    // ✅ Normal checkout window open for 2.5 hours after shift end
    const graceOutLateMins = 150;

    return {
        type,
        startHHMM: base.startHHMM,
        endHHMM: base.endHHMM,
        lunchStartHHMM,
        lunchEndHHMM,
        graceOutLateMins,
    };
}

function computeCheckInWindowByShift(shift) {
    const startM = minutesFromHHMM(shift.startHHMM);
    if (startM == null) return null;

    if (shift.type === "SHIFT_07_19") {
        const openM = startM - 60; // 06:00
        const closeM = startM + 45; // 07:45
        return {
            openMins: openM,
            closeMins: closeM,
            openHHMM: hhmmFromMinutes(openM),
            closeHHMM: hhmmFromMinutes(closeM),
        };
    }

    const openM = startM - 60; // 09:00
    const closeM = startM - 15; // 09:45
    return {
        openMins: openM,
        closeMins: closeM,
        openHHMM: hhmmFromMinutes(openM),
        closeHHMM: hhmmFromMinutes(closeM),
    };
}

function computeCheckOutWindow(shift) {
    const endM = minutesFromHHMM(shift.endHHMM);
    if (endM == null) return null;

    const openM = endM;
    const closeM = endM + (num(shift.graceOutLateMins) ?? 10);

    return {
        openMins: openM,
        closeMins: closeM,
        openHHMM: hhmmFromMinutes(openM),
        closeHHMM: hhmmFromMinutes(closeM),
    };
}

// ------------------
// Phase 3: Emergency policy helpers
// ------------------
const mustRequireAssignment = (vendor) => vendor?.attendancePolicy?.requireAssignment !== false;

const isSupervisor = (vendor) => {
    const role = String(vendor?.role || "").toLowerCase();
    // adjust to your actual role names
    return role.includes("supervisor") || role.includes("site_supervisor") || role.includes("admin");
};

function ymKeyIST(d = new Date()) {
    // YYYY-MM (IST)
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
        year: "numeric",
        month: "2-digit",
    }).formatToParts(d);
    const y = parts.find((p) => p.type === "year")?.value;
    const m = parts.find((p) => p.type === "month")?.value;
    return `${y}-${m}`;
}

async function countEmergencyUsedThisMonth({ vendorId }) {
    const k = ymKeyIST(new Date());
    const start = new Date(`${k}-01T00:00:00.000Z`); // range is fuzzy with Z, but good enough as we filter by dateKey too below
    // Better: count by dateKey prefix "YYYY-MM"
    const prefix = k; // dateKey is YYYY-MM-DD (IST)
    return AttendanceSession.countDocuments({
        vendorId,
        checkoutType: "EMERGENCY",
        "approval.status": "APPROVED",
        dateKey: { $regex: `^${prefix}-` },
    });
}

function getEmergencyLimit(vendor) {
    const limit = num(vendor?.attendancePolicy?.emergencyMonthlyLimit);
    return limit != null ? limit : 2;
}

function isEmergencyAllowedByPolicy(vendor) {
    return vendor?.attendancePolicy?.allowEmergencyCheckout !== false;
}

function requireApprovalForEmergency(vendor) {
    return vendor?.attendancePolicy?.requireSupervisorApprovalForEmergency !== false;
}

// Resolve location securely (project scope)
async function resolveLocationForVendor({ vendor, locationId }) {
    const projectId = vendor?.projectId ?? null;

    if (!locationId) {
        return {
            loc: null,
            err: { status: 400, message: "locationId is required (select your site/plot)." },
        };
    }

    const projectScope =
        projectId != null
            ? { projectId: String(projectId) }
            : { $or: [{ projectId: null }, { projectId: { $exists: false } }] };

    const loc = await AttendanceLocation.findOne({
        _id: locationId,
        isActive: true,
        ...projectScope,
    }).lean();

    if (!loc) {
        return { loc: null, err: { status: 400, message: "Invalid location for your project." } };
    }

    if (loc.type === "COMMUNITY") {
        return { loc: null, err: { status: 400, message: "Please select a Plot/Site (not Community)." } };
    }

    return { loc, err: null };
}

function computeDistanceMeta({ lat, lng, loc }) {
    const nLat = num(lat);
    const nLng = num(lng);
    if (nLat == null || nLng == null) return { distanceM: null, radiusM: null, within: null };

    const lLat = num(loc?.lat);
    const lLng = num(loc?.lng);
    const radiusM = num(loc?.radiusM) ?? 150;

    if (lLat == null || lLng == null) return { distanceM: null, radiusM, within: null };

    const distanceM = haversineMeters(nLat, nLng, lLat, lLng);
    const dist = Number.isFinite(distanceM) ? Math.round(distanceM) : null;

    return { distanceM: dist, radiusM, within: dist != null ? dist <= radiusM : null };
}

// ------------------
// endpoints (existing)
// ------------------
export const getMeAttendanceConfig = async (req, res) => {
    const vendorId = req.vendor?._id;

    const vendor = await VendorUsers.findById(vendorId).populate("assignedLocationIds").lean();
    if (!vendor) return res.status(404).json({ success: false, message: "User not found" });

    const assigned = (vendor.assignedLocationIds || []).filter((l) => l && l.isActive);

    const plotItems = assigned.filter((l) => l.type === "PLOT");
    const communityIds = [
        ...new Set(
            plotItems.map((p) => (p.parentCommunityId ? String(p.parentCommunityId) : "")).filter(Boolean)
        ),
    ];

    const communities = communityIds.length
        ? await AttendanceLocation.find({ _id: { $in: communityIds }, isActive: true }).lean()
        : [];

    const groupedCommunities = communities.map((c) => ({
        _id: c._id,
        type: c.type,
        name: c.name,
        address: c.address,
        lat: c.lat,
        lng: c.lng,
        radiusM: c.radiusM,
        polygon: c.polygon || [],
        plots: plotItems
            .filter((p) => String(p.parentCommunityId || "") === String(c._id))
            .map((p) => ({
                _id: p._id,
                type: p.type,
                name: p.name,
                plotNo: p.plotNo || "",
                address: p.address,
                lat: p.lat,
                lng: p.lng,
                radiusM: p.radiusM,
                parentCommunityId: p.parentCommunityId,
            })),
    }));

    const standalone = assigned
        .filter((l) => {
            if (l.type === "OFFICE" || l.type === "SITE") return true;
            if (l.type === "PLOT" && !l.parentCommunityId) return true;
            if (l.type === "COMMUNITY") return true;
            return false;
        })
        .map((l) => ({
            _id: l._id,
            type: l.type,
            name: l.name,
            plotNo: l.plotNo || "",
            parentCommunityId: l.parentCommunityId || null,
            address: l.address,
            lat: l.lat,
            lng: l.lng,
            radiusM: l.radiusM,
            polygon: l.polygon || [],
            isActive: l.isActive,
        }));

    return res.json({
        success: true,
        vendor: {
            _id: vendor._id,
            username: vendor.username,
            mobile: vendor.mobile,
            role: vendor.role,
            department: vendor.department,
            projectId: vendor.projectId || null,
            isRestricted: !!vendor.isRestricted,
            restrictionReason: vendor.restrictionReason || "",
            payroll: vendor.payroll || {},
            attendancePolicy: vendor.attendancePolicy || {},
            assignedLocations: standalone,
            assignedCommunities: groupedCommunities,
        },
    });
};

export const getToday = async (req, res) => {
    const vendorId = req.vendor?._id;
    const todayKey = toDateKey(new Date());

    const shift = resolveShiftForVendor(req.vendor);
    const nowMins = minutesNowIST();

    const checkInWin = computeCheckInWindowByShift(shift);
    const checkOutWin = computeCheckOutWindow(shift);

    const sessions = await AttendanceSession.find({ vendorId, dateKey: todayKey }).sort({ sessionNo: -1 }).lean();
    const openSession = sessions.find((s) => s.status === "OPEN") || null;
    const latest = sessions[0] || null;

    // Phase 3: expose emergency capability + remaining count
    let emergencyRemaining = null;
    if (isEmergencyAllowedByPolicy(req.vendor)) {
        const limit = getEmergencyLimit(req.vendor);
        const used = await countEmergencyUsedThisMonth({ vendorId });
        emergencyRemaining = Math.max(0, limit - used);
    }

    return res.json({
        success: true,
        dateKey: todayKey,
        session: openSession || latest || null,
        openSession,
        sessions,
        policy: {
            shift,
            requireAssignment: mustRequireAssignment(req.vendor),
            geofenceBlocking: false,
            emergency: {
                allow: isEmergencyAllowedByPolicy(req.vendor),
                requireApproval: requireApprovalForEmergency(req.vendor),
                monthlyLimit: getEmergencyLimit(req.vendor),
                remainingThisMonth: emergencyRemaining,
            },
        },
        ui: {
            nowHHMM: hhmmFromMinutes(nowMins),
            canCheckInNow: isNowWithinWindow(nowMins, checkInWin),
            canCheckoutNow: isNowWithinWindow(nowMins, checkOutWin),
            checkInWindow: checkInWin ? { open: checkInWin.openHHMM, close: checkInWin.closeHHMM } : null,
            checkOutWindow: checkOutWin ? { open: checkOutWin.openHHMM, close: checkOutWin.closeHHMM } : null,
            // helper: show emergency button only if session OPEN + allowed
            canEmergencyCheckout: !!openSession && isEmergencyAllowedByPolicy(req.vendor),
        },
    });
};

// (nearby unchanged)
export const getNearbyLocations = async (req, res) => {
    try {
        const vendorId = req.vendor?._id;

        const vendor = await VendorUsers.findById(vendorId).select("_id isActive").lean();
        if (!vendor) return res.status(401).json({ ok: false, message: "Unauthorized" });
        if (vendor.isActive === false) return res.status(403).json({ ok: false, message: "User is inactive" });

        const lat = Number(req.query.lat);
        const lng = Number(req.query.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
            return res.status(400).json({ ok: false, message: "Invalid GPS coordinates" });
        }

        const limitRaw = Number(req.query.limit || 30);
        const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 100) : 30;

        const reqMax = Number(req.query.maxDistanceM || 20000);
        const maxDistanceM = Number.isFinite(reqMax) ? Math.min(Math.max(reqMax, 250), 20000) : 20000;

        const pointGeoQuery = {
            isActive: true,
            type: { $in: ["SITE", "PLOT", "OFFICE"] },
            geo: { $exists: true },
        };

        const pointRows = await AttendanceLocation.aggregate([
            {
                $geoNear: {
                    near: { type: "Point", coordinates: [lng, lat] },
                    distanceField: "distanceM",
                    spherical: true,
                    maxDistance: maxDistanceM,
                    query: pointGeoQuery,
                },
            },
            { $limit: limit },
            {
                $project: {
                    _id: 1,
                    type: 1,
                    name: 1,
                    address: 1,
                    plotNo: 1,
                    parentCommunityId: 1,
                    lat: 1,
                    lng: 1,
                    radiusM: 1,
                    distanceM: 1,
                },
            },
        ]);

        const pointsDecorated = pointRows.map((r) => {
            const distanceM = Number.isFinite(r.distanceM) ? Math.round(r.distanceM) : null;
            const radiusM = Number(r.radiusM || 150);
            const withinRange = distanceM != null ? distanceM <= radiusM : null;

            return {
                ...r,
                distanceM,
                radiusM,
                withinRange,
                plotNo: r.plotNo || "",
                parentCommunityId: r.parentCommunityId || null,
            };
        });

        const communityGeoQuery = {
            isActive: true,
            type: "COMMUNITY",
            geo: { $exists: true },
        };

        const communityRows = await AttendanceLocation.aggregate([
            {
                $geoNear: {
                    near: { type: "Point", coordinates: [lng, lat] },
                    distanceField: "distanceM",
                    spherical: true,
                    maxDistance: maxDistanceM,
                    query: communityGeoQuery,
                },
            },
            { $limit: Math.min(limit, 50) },
            {
                $project: {
                    _id: 1,
                    type: 1,
                    name: 1,
                    address: 1,
                    lat: 1,
                    lng: 1,
                    radiusM: 1,
                    distanceM: 1,
                    polygon: 1,
                    polygons: 1,
                    markers: 1,
                },
            },
        ]);

        const communitiesDirect = communityRows.map((c) => ({
            _id: c._id,
            type: "COMMUNITY",
            name: c.name,
            address: c.address || "",
            lat: c.lat,
            lng: c.lng,
            radiusM: Number(c.radiusM || 150),
            distanceM: Number.isFinite(c.distanceM) ? Math.round(c.distanceM) : null,
            polygon: Array.isArray(c.polygon) ? c.polygon : [],
            polygons: Array.isArray(c.polygons) ? c.polygons : [],
            markers: Array.isArray(c.markers) ? c.markers : [],
            plots: [],
        }));

        const plotsWithCommunity = pointsDecorated.filter((x) => x.type === "PLOT" && x.parentCommunityId);

        const communityIdsFromPlots = [
            ...new Set(plotsWithCommunity.map((p) => String(p.parentCommunityId)).filter(Boolean)),
        ];

        const communitiesFromPlotsRaw = communityIdsFromPlots.length
            ? await AttendanceLocation.find({
                _id: { $in: communityIdsFromPlots },
                isActive: true,
                type: "COMMUNITY",
            })
                .select("_id type name address lat lng radiusM polygon polygons markers")
                .lean()
            : [];

        const communitiesFromPlots = communitiesFromPlotsRaw
            .map((c) => {
                const plots = plotsWithCommunity
                    .filter((p) => String(p.parentCommunityId) === String(c._id))
                    .sort((a, b) => (a.distanceM ?? 9e15) - (b.distanceM ?? 9e15));

                if (!plots.length) return null;

                const nearest = plots[0];
                return {
                    _id: c._id,
                    type: "COMMUNITY",
                    name: c.name,
                    address: c.address || "",
                    lat: c.lat,
                    lng: c.lng,
                    radiusM: Number(c.radiusM || 150),
                    polygon: Array.isArray(c.polygon) ? c.polygon : [],
                    polygons: Array.isArray(c.polygons) ? c.polygons : [],
                    markers: Array.isArray(c.markers) ? c.markers : [],
                    distanceM: nearest?.distanceM ?? null,
                    plots: plots.map((p) => ({
                        _id: p._id,
                        type: p.type,
                        name: p.name,
                        plotNo: p.plotNo || "",
                        address: p.address || "",
                        lat: p.lat,
                        lng: p.lng,
                        radiusM: p.radiusM,
                        distanceM: p.distanceM,
                        withinRange: p.withinRange,
                        parentCommunityId: p.parentCommunityId,
                    })),
                };
            })
            .filter(Boolean);

        const byId = new Map();
        for (const c of communitiesDirect) byId.set(String(c._id), c);

        for (const c of communitiesFromPlots) {
            const key = String(c._id);
            const prev = byId.get(key);

            if (!prev) byId.set(key, c);
            else {
                byId.set(key, {
                    ...prev,
                    ...c,
                    distanceM: prev.distanceM ?? c.distanceM,
                    plots: c.plots || prev.plots || [],
                    polygon: (prev.polygon?.length ? prev.polygon : c.polygon) || [],
                    polygons: (prev.polygons?.length ? prev.polygons : c.polygons) || [],
                    markers: (prev.markers?.length ? prev.markers : c.markers) || [],
                });
            }
        }

        const mergedCommunities = Array.from(byId.values()).sort(
            (a, b) => (a.distanceM ?? 9e15) - (b.distanceM ?? 9e15)
        );

        const standalone = pointsDecorated.filter((x) => {
            if (x.type === "OFFICE" || x.type === "SITE") return true;
            if (x.type === "PLOT" && !x.parentCommunityId) return true;
            return false;
        });

        standalone.sort((a, b) => (a.distanceM ?? 9e15) - (b.distanceM ?? 9e15));

        return res.json({
            ok: true,
            gps: { lat, lng },
            limit,
            maxDistanceM,
            communities: mergedCommunities,
            locations: standalone,
        });
    } catch (e) {
        console.error(e);
        return res.status(500).json({ ok: false, message: e?.message || "Failed to fetch nearby locations" });
    }
};

/**
 * CHECK-IN (Phase 2 time window enforced)
 */
export const checkIn = async (req, res) => {
    const vendorId = req.vendor?._id;
    const { lat, lng, accuracyM, source, locationId, selfieUrl } = req.body || {};

    const vendor = await VendorUsers.findById(vendorId).lean();
    if (!vendor) return res.status(404).json({ success: false, message: "User not found" });

    if (vendor.isRestricted) {
        return res.status(403).json({
            success: false,
            message: vendor.restrictionReason || "You are restricted by admin. Check-in blocked.",
        });
    }

    const shift = resolveShiftForVendor(vendor);
    const nowMins = minutesNowIST();
    const inWin = computeCheckInWindowByShift(shift);

    if (!isNowWithinWindow(nowMins, inWin)) {
        return res.status(403).json({
            success: false,
            code: "CHECKIN_WINDOW_CLOSED",
            message: `Check-in allowed only between ${windowText(inWin)} for your shift.`,
            meta: { shiftType: shift.type, window: inWin, nowHHMM: hhmmFromMinutes(nowMins) },
        });
    }

    const nLat = num(lat);
    const nLng = num(lng);
    if (nLat == null || nLng == null) return res.status(400).json({ success: false, message: "Invalid lat/lng" });

    if (!selfieUrl || typeof selfieUrl !== "string" || selfieUrl.trim().length < 5) {
        return res.status(400).json({ success: false, message: "selfieUrl is required." });
    }

    const todayKey = toDateKey(new Date());

    const existingOpen = await AttendanceSession.findOne({ vendorId, dateKey: todayKey, status: "OPEN" }).lean();
    if (existingOpen) {
        return res.status(409).json({
            success: false,
            message: "You are already checked-in. Please check-out first.",
            session: existingOpen,
        });
    }

    const { loc, err } = await resolveLocationForVendor({ vendor, locationId });
    if (err) return res.status(err.status).json({ success: false, message: err.message });

    const dmeta = computeDistanceMeta({ lat: nLat, lng: nLng, loc });

    let activeCommunityId = null;
    if (loc.type === "PLOT" && loc.parentCommunityId) activeCommunityId = loc.parentCommunityId;

    const now = new Date();
    const countToday = await AttendanceSession.countDocuments({ vendorId, dateKey: todayKey });
    const sessionNo = countToday + 1;

    const flags = [];
    const acc = num(accuracyM);
    if (acc != null && acc > 80) pushFlag(flags, "LOW_ACCURACY");

    const doc = await AttendanceSession.create({
        vendorId,
        dateKey: todayKey,
        sessionNo,
        checkInAt: now,
        status: "OPEN",
        durationMins: 0,
        flags,

        shift: {
            type: shift.type,
            startHHMM: shift.startHHMM,
            endHHMM: shift.endHHMM,
            lunchStartHHMM: shift.lunchStartHHMM,
            lunchEndHHMM: shift.lunchEndHHMM,
            graceInEarlyMins: 60,
            graceInLateMins: shift.type === "SHIFT_07_19" ? 45 : -15,
            graceOutLateMins: shift.graceOutLateMins,
        },

        activeLocationId: loc._id,
        activeCommunityId,
        checkInSelfieUrl: selfieUrl.trim(),

        checkIn: {
            lat: nLat,
            lng: nLng,
            accuracyM: acc ?? undefined,
            locationId: loc._id,
            distanceM: dmeta.distanceM ?? undefined,
            radiusM: dmeta.radiusM ?? undefined,
            withinRange: dmeta.within ?? undefined,
            source: source || "MOBILE",
        },
    });

    return res.json({
        success: true,
        session: doc,
        policy: {
            requireAssignment: mustRequireAssignment(vendor),
            geofenceBlocking: false,
            shift,
            checkInWindow: inWin ? { open: inWin.openHHMM, close: inWin.closeHHMM } : null,
        },
    });
};

/**
 * SWITCH SITE (unchanged)
 */
export const switchSite = async (req, res) => {
    const vendorId = req.vendor?._id;
    const { lat, lng, accuracyM, source, newLocationId, selfieUrl } = req.body || {};

    const vendor = await VendorUsers.findById(vendorId).lean();
    if (!vendor) return res.status(404).json({ success: false, message: "User not found" });

    if (vendor.isRestricted) {
        return res.status(403).json({
            success: false,
            message: vendor.restrictionReason || "You are restricted by admin. Switch blocked.",
        });
    }

    const nLat = num(lat);
    const nLng = num(lng);
    if (nLat == null || nLng == null) return res.status(400).json({ success: false, message: "Invalid lat/lng" });

    if (!newLocationId) return res.status(400).json({ success: false, message: "newLocationId is required." });

    if (!selfieUrl || typeof selfieUrl !== "string" || selfieUrl.trim().length < 5) {
        return res.status(400).json({ success: false, message: "selfieUrl is required." });
    }

    const todayKey = toDateKey(new Date());

    const session = await AttendanceSession.findOne({ vendorId, dateKey: todayKey, status: "OPEN" }).sort({
        checkInAt: -1,
    });
    if (!session) return res.status(404).json({ success: false, message: "No active (OPEN) session for today" });

    const { loc, err } = await resolveLocationForVendor({ vendor, locationId: newLocationId });
    if (err) return res.status(err.status).json({ success: false, message: err.message });

    const dmeta = computeDistanceMeta({ lat: nLat, lng: nLng, loc });

    let activeCommunityId = null;
    if (loc.type === "PLOT" && loc.parentCommunityId) activeCommunityId = loc.parentCommunityId;

    const acc = num(accuracyM);

    session.switchLogs = Array.isArray(session.switchLogs) ? session.switchLogs : [];
    session.switchLogs.push({
        at: new Date(),
        fromLocationId: session.activeLocationId || session.checkIn?.locationId || null,
        toLocationId: loc._id,
        selfieUrl: selfieUrl.trim(),
        point: {
            lat: nLat,
            lng: nLng,
            accuracyM: acc ?? undefined,
            locationId: loc._id,
            distanceM: dmeta.distanceM ?? undefined,
            radiusM: dmeta.radiusM ?? undefined,
            withinRange: dmeta.within ?? undefined,
            source: source || "MOBILE",
        },
    });

    session.activeLocationId = loc._id;
    session.activeCommunityId = activeCommunityId;

    await session.save();

    return res.json({ success: true, session, policy: { geofenceBlocking: false } });
};

/**
 * CHECK-OUT (NORMAL) - Phase 2 window enforced
 */
export const checkOut = async (req, res) => {
    const vendorId = req.vendor?._id;
    const { lat, lng, accuracyM, source, selfieUrl } = req.body || {};

    const vendor = await VendorUsers.findById(vendorId).lean();
    if (!vendor) return res.status(404).json({ success: false, message: "User not found" });

    if (vendor.isRestricted) {
        return res.status(403).json({
            success: false,
            message: vendor.restrictionReason || "You are restricted by admin. Check-out blocked.",
        });
    }

    const shift = resolveShiftForVendor(vendor);
    const nowMins = minutesNowIST();
    const outWin = computeCheckOutWindow(shift);

    if (!isNowWithinWindow(nowMins, outWin)) {
        return res.status(403).json({
            success: false,
            code: "CHECKOUT_WINDOW_CLOSED",
            message: `Checkout allowed only between ${windowText(outWin)} for your shift.`,
            meta: { shiftType: shift.type, window: outWin, nowHHMM: hhmmFromMinutes(nowMins) },
        });
    }

    const nLat = num(lat);
    const nLng = num(lng);
    if (nLat == null || nLng == null) return res.status(400).json({ success: false, message: "Invalid lat/lng" });

    if (!selfieUrl || typeof selfieUrl !== "string" || selfieUrl.trim().length < 5) {
        return res.status(400).json({ success: false, message: "selfieUrl is required." });
    }

    const todayKey = toDateKey(new Date());

    const session = await AttendanceSession.findOne({ vendorId, dateKey: todayKey, status: "OPEN" }).sort({
        checkInAt: -1,
    });
    if (!session) return res.status(404).json({ success: false, message: "No active (OPEN) session for today" });

    const activeLocationId = session.activeLocationId || session.checkIn?.locationId;
    if (!activeLocationId) {
        return res.status(409).json({ success: false, message: "Invalid session state (missing active location)." });
    }

    const activeLoc = await AttendanceLocation.findById(activeLocationId).lean();
    if (!activeLoc) return res.status(409).json({ success: false, message: "Active location not found. Contact admin." });

    const activeCheck = withinLocationRadius({ lat: nLat, lng: nLng, loc: activeLoc });

    let communityMeta = null;
    const communityId = session.activeCommunityId || activeLoc.parentCommunityId || null;

    if (communityId) {
        const community = await AttendanceLocation.findById(communityId).lean();
        if (community) {
            const poly = Array.isArray(community.polygon) ? community.polygon : [];
            if (poly.length >= 3) {
                const withinCommunity = pointInPolygon(nLat, nLng, poly);
                communityMeta = { method: "POLYGON", communityId: community._id, name: community.name, within: withinCommunity };
            } else {
                const communityCheck = withinLocationRadius({ lat: nLat, lng: nLng, loc: community });
                communityMeta = {
                    method: "RADIUS",
                    communityId: community._id,
                    name: community.name,
                    within: !!communityCheck.within,
                    radiusM: Math.round(communityCheck.radiusM),
                    distanceM: communityCheck.distanceM != null ? Math.round(communityCheck.distanceM) : null,
                };
            }
        }
    }

    const now = new Date();
    const mins = Math.max(0, Math.round((now.getTime() - new Date(session.checkInAt).getTime()) / 60000));

    const flags = Array.isArray(session.flags) ? [...session.flags] : [];
    const acc = num(accuracyM);
    if (acc != null && acc > 80) pushFlag(flags, "LOW_ACCURACY");

    const minFullDayMins = num(vendor?.payroll?.minFullDayMins);
    if (minFullDayMins != null && mins < minFullDayMins) pushFlag(flags, "SHORT_SHIFT");

    session.checkOutAt = now;
    session.status = "CLOSED";
    session.durationMins = mins;
    session.flags = flags;

    session.checkoutType = "NORMAL";
    session.checkOutSelfieUrl = selfieUrl.trim();

    session.checkOut = {
        lat: nLat,
        lng: nLng,
        accuracyM: acc ?? undefined,
        locationId: activeLoc._id,
        distanceM: activeCheck.distanceM != null ? Math.round(activeCheck.distanceM) : undefined,
        radiusM: activeCheck.radiusM != null ? Math.round(activeCheck.radiusM) : undefined,
        withinRange: !!activeCheck.within,
        source: source || "MOBILE",
    };

    if (!session.shift || !session.shift.type) {
        session.shift = {
            type: shift.type,
            startHHMM: shift.startHHMM,
            endHHMM: shift.endHHMM,
            lunchStartHHMM: shift.lunchStartHHMM,
            lunchEndHHMM: shift.lunchEndHHMM,
            graceInEarlyMins: 60,
            graceInLateMins: shift.type === "SHIFT_07_19" ? 45 : -15,
            graceOutLateMins: shift.graceOutLateMins,
        };
    }

    await session.save();

    // ✅ NEW: compute+persist payout/day record
    await upsertWorkerWorkDayFromAttendance(vendor, session, now);

    return res.json({
        success: true,
        session,
        policy: {
            geofenceBlocking: false,
            shift,
            checkOutWindow: outWin ? { open: outWin.openHHMM, close: outWin.closeHHMM } : null,
        },
        meta: {
            activeLocation: {
                id: activeLoc._id,
                name: activeLoc.name,
                type: activeLoc.type,
                radiusM: Math.round(activeCheck.radiusM),
                distanceM: activeCheck.distanceM != null ? Math.round(activeCheck.distanceM) : null,
                within: !!activeCheck.within,
            },
            community: communityMeta,
        },
    });
};

// ------------------
// Phase 3 NEW ENDPOINTS
// ------------------

/**
 * POST /vendor/attendance/checkout/emergency
 * Body: { lat, lng, accuracyM, source, selfieUrl, reason }
 *
 * ✅ allowed any time after check-in (OPEN session exists)
 * ✅ marks checkoutType=EMERGENCY
 * ✅ approval: PENDING (if requireApprovalForEmergency)
 * ✅ dayStatus: PENDING until approved, then HALF
 */
export const emergencyCheckout = async (req, res) => {
    const vendorId = req.vendor?._id;
    const { lat, lng, accuracyM, source, selfieUrl, reason } = req.body || {};

    const vendor = await VendorUsers.findById(vendorId).lean();
    if (!vendor) return res.status(404).json({ success: false, message: "User not found" });

    if (vendor.isRestricted) {
        return res.status(403).json({
            success: false,
            message: vendor.restrictionReason || "You are restricted by admin. Emergency checkout blocked.",
        });
    }

    if (!isEmergencyAllowedByPolicy(vendor)) {
        return res.status(403).json({ success: false, code: "EMERGENCY_DISABLED", message: "Emergency checkout is disabled." });
    }

    // Monthly limit (approved emergencies)
    const limit = getEmergencyLimit(vendor);
    const used = await countEmergencyUsedThisMonth({ vendorId });
    if (used >= limit) {
        return res.status(403).json({
            success: false,
            code: "EMERGENCY_LIMIT_REACHED",
            message: `Emergency checkout limit reached for this month (${limit}).`,
            meta: { limit, used },
        });
    }

    const nLat = num(lat);
    const nLng = num(lng);
    if (nLat == null || nLng == null) return res.status(400).json({ success: false, message: "Invalid lat/lng" });

    if (!selfieUrl || typeof selfieUrl !== "string" || selfieUrl.trim().length < 5) {
        return res.status(400).json({ success: false, message: "selfieUrl is required." });
    }

    const todayKey = toDateKey(new Date());

    const session = await AttendanceSession.findOne({ vendorId, dateKey: todayKey, status: "OPEN" }).sort({
        checkInAt: -1,
    });
    if (!session) return res.status(404).json({ success: false, message: "No active (OPEN) session for today" });

    if (session.checkoutType === "EMERGENCY" || session.emergency?.requested) {
        return res.status(409).json({
            success: false,
            code: "EMERGENCY_ALREADY_REQUESTED",
            message: "Emergency checkout already requested for this session.",
            session,
        });
    }

    const activeLocationId = session.activeLocationId || session.checkIn?.locationId;
    if (!activeLocationId) return res.status(409).json({ success: false, message: "Invalid session state (missing active location)." });

    const activeLoc = await AttendanceLocation.findById(activeLocationId).lean();
    if (!activeLoc) return res.status(409).json({ success: false, message: "Active location not found. Contact admin." });

    const activeCheck = withinLocationRadius({ lat: nLat, lng: nLng, loc: activeLoc });

    // close session immediately (so they can't keep switching/checking out again)
    const now = new Date();
    const mins = Math.max(0, Math.round((now.getTime() - new Date(session.checkInAt).getTime()) / 60000));

    const flags = Array.isArray(session.flags) ? [...session.flags] : [];
    const acc = num(accuracyM);
    if (acc != null && acc > 80) pushFlag(flags, "LOW_ACCURACY");

    session.checkOutAt = now;
    session.status = "CLOSED";
    session.durationMins = mins;
    session.flags = flags;

    session.checkoutType = "EMERGENCY";
    session.checkOutSelfieUrl = selfieUrl.trim();

    session.checkOut = {
        lat: nLat,
        lng: nLng,
        accuracyM: acc ?? undefined,
        locationId: activeLoc._id,
        distanceM: activeCheck.distanceM != null ? Math.round(activeCheck.distanceM) : undefined,
        radiusM: activeCheck.radiusM != null ? Math.round(activeCheck.radiusM) : undefined,
        withinRange: !!activeCheck.within,
        source: source || "MOBILE",
    };

    session.emergency = {
        requested: true,
        reason: String(reason || "").slice(0, 300),
        requestedAt: now,
    };

    const requireApproval = requireApprovalForEmergency(vendor);

    session.approval = {
        status: requireApproval ? "PENDING" : "APPROVED",
        by: requireApproval ? null : null,
        at: requireApproval ? null : now,
        note: requireApproval ? "" : "Auto-approved (policy)",
    };

    // As you want: emergency => half day when approved
    session.dayStatus = requireApproval ? "PENDING" : "HALF";

    await session.save();

    // ✅ NEW: compute+persist payout/day record (HALF/ABSENT/FULL as per checkout time)
    await upsertWorkerWorkDayFromAttendance(vendor, session, now);

    return res.json({
        success: true,
        session,
        policy: {
            emergency: {
                requireApproval,
                limit,
                used,
                remainingAfter: Math.max(0, limit - used),
            },
        },
        meta: {
            activeLocation: {
                id: activeLoc._id,
                name: activeLoc.name,
                type: activeLoc.type,
                radiusM: Math.round(activeCheck.radiusM),
                distanceM: activeCheck.distanceM != null ? Math.round(activeCheck.distanceM) : null,
                within: !!activeCheck.within,
            },
        },
        message: requireApproval
            ? "Emergency checkout requested. Waiting for supervisor approval."
            : "Emergency checkout completed.",
    });
};

/**
 * GET /vendor/attendance/emergency/pending?dateKey=YYYY-MM-DD
 * Supervisor dashboard list.
 */
export const getPendingEmergencyRequests = async (req, res) => {
    const supervisorId = req.vendor?._id;

    const supervisor = await VendorUsers.findById(supervisorId).lean();
    if (!supervisor) return res.status(401).json({ success: false, message: "Unauthorized" });
    if (!isSupervisor(supervisor)) return res.status(403).json({ success: false, message: "Supervisor access required" });

    const dateKey = String(req.query.dateKey || toDateKey(new Date()));

    const rows = await AttendanceSession.find({
        dateKey,
        checkoutType: "EMERGENCY",
        "approval.status": "PENDING",
    })
        .sort({ "emergency.requestedAt": -1 })
        .populate("vendorId", "username fullName mobile role department projectId")
        .populate("activeLocationId", "name type address plotNo")
        .lean();

    return res.json({
        success: true,
        dateKey,
        count: rows.length,
        requests: rows.map((s) => ({
            _id: s._id,
            vendor: s.vendorId,
            activeLocation: s.activeLocationId,
            checkInAt: s.checkInAt,
            checkOutAt: s.checkOutAt,
            durationMins: s.durationMins,
            emergency: s.emergency,
            approval: s.approval,
        })),
    });
};

/**
 * POST /vendor/attendance/emergency/decision
 * Body: { sessionId, decision: "APPROVE"|"REJECT", note }
 */
export const decideEmergencyRequest = async (req, res) => {
    const supervisorId = req.vendor?._id;
    const { sessionId, decision, note } = req.body || {};

    const supervisor = await VendorUsers.findById(supervisorId).lean();
    if (!supervisor) return res.status(401).json({ success: false, message: "Unauthorized" });
    if (!isSupervisor(supervisor)) return res.status(403).json({ success: false, message: "Supervisor access required" });

    if (!sessionId || !mongoose.Types.ObjectId.isValid(sessionId)) {
        return res.status(400).json({ success: false, message: "sessionId is required" });
    }

    const dec = String(decision || "").toUpperCase();
    if (dec !== "APPROVE" && dec !== "REJECT") {
        return res.status(400).json({ success: false, message: 'decision must be "APPROVE" or "REJECT"' });
    }

    const session = await AttendanceSession.findById(sessionId);
    if (!session) return res.status(404).json({ success: false, message: "Session not found" });

    if (session.checkoutType !== "EMERGENCY" || !session.emergency?.requested) {
        return res.status(409).json({ success: false, message: "Not an emergency request session" });
    }

    if (session.approval?.status !== "PENDING") {
        return res.status(409).json({ success: false, message: `Already ${session.approval?.status}` });
    }

    session.approval.status = dec === "APPROVE" ? "APPROVED" : "REJECTED";
    session.approval.by = supervisorId;
    session.approval.at = new Date();
    session.approval.note = String(note || "").slice(0, 300);

    // Your rule:
    // - Approved emergency => HALF day
    // - Rejected => ABSENT (or keep PENDING, but you want strict)
    session.dayStatus = dec === "APPROVE" ? "HALF" : "ABSENT";

    await session.save();

    return res.json({
        success: true,
        session: {
            _id: session._id,
            vendorId: session.vendorId,
            dateKey: session.dateKey,
            checkoutType: session.checkoutType,
            emergency: session.emergency,
            approval: session.approval,
            dayStatus: session.dayStatus,
        },
    });
};
