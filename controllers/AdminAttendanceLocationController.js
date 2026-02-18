// controllers/AdminAttendanceLocationController.js
import AttendanceLocation from "../models/AttendanceLocation.js";

const TYPES = ["COMMUNITY", "PLOT", "SITE", "OFFICE"];

const clamp = (n, min, max) => Math.min(Math.max(n, min), max);

// ✅ Create/update child plots from community markers
async function syncPlotsFromCommunityMarkers({ communityDoc, markers }) {
    const communityId = communityDoc._id;
    const projectId = communityDoc.projectId ?? null;

    const points = Array.isArray(markers)
        ? markers
            .map((m) => ({ lat: Number(m?.lat), lng: Number(m?.lng) }))
            .filter((m) => Number.isFinite(m.lat) && Number.isFinite(m.lng))
        : [];

    // Load existing plots for this community
    const existing = await AttendanceLocation.find({
        type: "PLOT",
        parentCommunityId: communityId,
        isActive: true,
    }).sort({ createdAt: 1 });

    // Upsert plots index-wise (stable ordering)
    const desiredCount = points.length;
    const keepCount = Math.min(existing.length, desiredCount);

    // Update existing plots
    for (let i = 0; i < keepCount; i++) {
        const p = existing[i];
        const pt = points[i];

        p.projectId = projectId;
        p.name = `${communityDoc.name} - Plot ${i + 1}`;
        p.plotNo = String(i + 1);

        p.lat = pt.lat;
        p.lng = pt.lng;

        // Plot radius (tweak as needed)
        p.radiusM = clamp(Number(p.radiusM || 80), 20, 300);

        p.isActive = true;
        await p.save();
    }

    // Create missing plots
    for (let i = existing.length; i < desiredCount; i++) {
        const pt = points[i];
        await AttendanceLocation.create({
            projectId,
            type: "PLOT",
            name: `${communityDoc.name} - Plot ${i + 1}`,
            plotNo: String(i + 1),
            parentCommunityId: communityId,
            lat: pt.lat,
            lng: pt.lng,
            radiusM: 80,
            address: communityDoc.address || "",
            isActive: true,
        });
    }

    // Deactivate extra plots if markers removed
    for (let i = desiredCount; i < existing.length; i++) {
        existing[i].isActive = false;
        await existing[i].save();
    }

    return { desiredCount };
}

async function syncPlotsFromCommunityPolygons({ communityDoc }) {
    const communityId = communityDoc._id;
    const projectId = communityDoc.projectId ?? null;

    const all = Array.isArray(communityDoc.polygons)
        ? communityDoc.polygons.filter((pg) => Array.isArray(pg) && pg.length >= 3)
        : [];

    // ✅ polygons[0] is boundary, rest are plots
    const plotPolys = all.length ? all.slice(1) : [];

    // existing plots (active+inactive) so we can reuse
    const existing = await AttendanceLocation.find({
        type: "PLOT",
        parentCommunityId: communityId,
    }).sort({ createdAt: 1 });

    const desiredCount = plotPolys.length;
    const keepCount = Math.min(existing.length, desiredCount);

    // update existing
    for (let i = 0; i < keepCount; i++) {
        const p = existing[i];
        const ring = plotPolys[i];
        const c = centroidFromRing(ring);

        p.projectId = projectId;
        p.type = "PLOT";
        p.parentCommunityId = communityId;

        p.name = p.name || `${communityDoc.name} - Plot ${i + 1}`;
        p.plotNo = p.plotNo || String(i + 1);

        if (c) {
            p.lat = c.lat;
            p.lng = c.lng;
        }

        // ✅ store plot polygon in plot.polygon (allowed by schema)
        p.polygon = ring;
        p.polygons = [];     // keep clean
        p.markers = [];      // keep clean

        p.address = p.address || communityDoc.address || "";
        p.radiusM = Number.isFinite(p.radiusM) && p.radiusM > 0 ? p.radiusM : 80;
        p.isActive = true;

        await p.save();
    }

    // create missing
    for (let i = existing.length; i < desiredCount; i++) {
        const ring = plotPolys[i];
        const c = centroidFromRing(ring);

        await AttendanceLocation.create({
            projectId,
            type: "PLOT",
            parentCommunityId: communityId,
            name: `${communityDoc.name} - Plot ${i + 1}`,
            plotNo: String(i + 1),
            lat: c?.lat,
            lng: c?.lng,
            radiusM: 80,
            address: communityDoc.address || "",
            polygon: ring, // ✅ plot shape
            polygons: [],
            markers: [],
            isActive: true,
        });
    }

    // deactivate extra if plot polygons removed
    for (let i = desiredCount; i < existing.length; i++) {
        existing[i].isActive = false;
        await existing[i].save();
    }

    return { desiredCount };
}

const centroidFromRing = (ring = []) => {
    if (!Array.isArray(ring) || ring.length < 3) return null;
    let sumLat = 0, sumLng = 0, count = 0;

    for (const p of ring) {
        const la = Number(p?.lat);
        const ln = Number(p?.lng);
        if (!Number.isFinite(la) || !Number.isFinite(ln)) continue;
        sumLat += la;
        sumLng += ln;
        count++;
    }
    if (!count) return null;
    return { lat: sumLat / count, lng: sumLng / count };
};

const centroidFromCommunityBody = ({ polygons, polygon }) => {
    // prefer first multipolygon ring
    const ring =
        Array.isArray(polygons) && polygons.length && Array.isArray(polygons[0]) && polygons[0].length
            ? polygons[0]
            : (Array.isArray(polygon) ? polygon : []);
    return centroidFromRing(ring);
};

const toNum = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

// ✅ optional projectId (NOT required)
const getProjectIdOptional = (req) => {
    const projectId =
        req.admin?.projectId ||
        req.user?.projectId ||
        req.query?.projectId ||
        req.body?.projectId;

    return projectId ? String(projectId) : null;
};

// basic polygon validation
const isPointArray = (arr) =>
    Array.isArray(arr) && arr.every((p) => Number.isFinite(Number(p?.lat)) && Number.isFinite(Number(p?.lng)));

const isPolygon = (arr) => isPointArray(arr) && arr.length >= 3;
const isPolygons = (arr) => Array.isArray(arr) && arr.some((pg) => isPolygon(pg));

export const listLocations = async (req, res) => {
    try {
        const projectId = getProjectIdOptional(req);
        const { type, isActive } = req.query;

        const q = {};
        if (projectId) q.projectId = projectId; // ✅ only filter if provided
        if (type) q.type = type;
        if (isActive === "true") q.isActive = true;
        if (isActive === "false") q.isActive = false;

        const rows = await AttendanceLocation.find(q).sort({ type: 1, createdAt: -1 }).lean();
        return res.json({ success: true, locations: rows });
    } catch (err) {
        console.error(err);
        return res.status(500).json({ success: false, message: "Failed to list locations" });
    }
};

export const createLocation = async (req, res) => {
    try {
        const projectId = getProjectIdOptional(req); // ✅ optional

        const {
            type = "SITE",
            name,
            lat,
            lng,
            radiusM = 150,
            address = "",
            parentCommunityId = null,
            plotNo = "",
            polygon = [],
            polygons = [],
            markers = [],
            meta = {},
            attendancePolicy,
        } = req.body || {};

        if (!TYPES.includes(type)) {
            return res.status(400).json({ success: false, message: "Invalid type" });
        }

        if (!name || String(name).trim().length < 2) {
            return res.status(400).json({ success: false, message: "name required" });
        }

        // ✅ COMMUNITY rules
        if (type === "COMMUNITY") {
            const hasMulti = isPolygons(polygons);
            const hasLegacy = isPolygon(polygon);

            if (!hasMulti && !hasLegacy) {
                return res.status(400).json({
                    success: false,
                    message: "Community boundary required (polygon or polygons).",
                });
            }

            // normalize polygons storage
            const normPolygon = hasLegacy ? polygon : (hasMulti ? polygons[0] : []);
            const normPolygons = hasMulti ? polygons : (hasLegacy ? [polygon] : []);

            // centroid: if admin didn't pass lat/lng, compute from boundary
            let nLat = toNum(lat);
            let nLng = toNum(lng);
            if (nLat == null || nLng == null) {
                const c = centroidFromCommunityBody({ polygons: normPolygons, polygon: normPolygon });
                nLat = c?.lat ?? undefined;
                nLng = c?.lng ?? undefined;
            }

            const doc = await AttendanceLocation.create({
                projectId,
                type,
                name: String(name).trim(),

                // ✅ store centroid so geo gets generated by model pre-save
                lat: nLat,
                lng: nLng,

                // ✅ do NOT force 0; keep default or allow admin override
                radiusM: toNum(radiusM) ?? 150,

                address: String(address || ""),
                parentCommunityId: null,
                plotNo: "",

                polygon: normPolygon,
                polygons: normPolygons,
                markers: isPointArray(markers) ? markers : [],
                meta: meta || {},
                attendancePolicy: attendancePolicy || undefined,
                isActive: true,
            });

            // ✅ Auto-create plots from markers (if markers exist)
            await syncPlotsFromCommunityMarkers({ communityDoc: doc, markers: doc.markers });
            await syncPlotsFromCommunityPolygons({ communityDoc: doc });

            return res.json({ success: true, location: doc });
        }

        // ✅ POINT rules (SITE/PLOT/OFFICE)
        const nLat = toNum(lat);
        const nLng = toNum(lng);
        if (nLat == null || nLng == null) {
            return res.status(400).json({ success: false, message: "valid lat/lng required" });
        }

        // ✅ PLOT must have parentCommunityId
        if (type === "PLOT" && !parentCommunityId) {
            return res.status(400).json({ success: false, message: "parentCommunityId required for PLOT" });
        }

        const doc = await AttendanceLocation.create({
            projectId,
            type,
            name: String(name).trim(),
            lat: nLat,
            lng: nLng,
            radiusM: toNum(radiusM) ?? 150,
            address: String(address || ""),
            parentCommunityId: type === "PLOT" ? parentCommunityId : null,
            plotNo: type === "PLOT" ? String(plotNo || "") : "",
            polygon: [],
            polygons: [],
            markers: [],
            meta: meta || {},
            attendancePolicy: attendancePolicy || undefined,
            isActive: true,
        });

        return res.json({ success: true, location: doc });
    } catch (err) {
        console.error(err);
        return res.status(500).json({ success: false, message: "Failed to create location" });
    }
};

export const updateLocation = async (req, res) => {
    try {
        const projectId = getProjectIdOptional(req); // optional
        const { id } = req.params;

        const q = { _id: id };
        if (projectId) q.projectId = projectId; // ✅ only scope if provided

        const loc = await AttendanceLocation.findOne(q);
        if (!loc) return res.status(404).json({ success: false, message: "location not found" });

        const patch = req.body || {};

        if (patch.name != null) loc.name = String(patch.name).trim();
        if (patch.type != null) {
            if (!TYPES.includes(patch.type)) return res.status(400).json({ success: false, message: "Invalid type" });
            loc.type = patch.type;
        }

        if (patch.lat !== undefined) {
            const n = toNum(patch.lat);
            loc.lat = n ?? undefined;
        }
        if (patch.lng !== undefined) {
            const n = toNum(patch.lng);
            loc.lng = n ?? undefined;
        }

        if (patch.radiusM != null) {
            const n = toNum(patch.radiusM);
            if (n == null) return res.status(400).json({ success: false, message: "invalid radiusM" });
            loc.radiusM = n;
        }

        if (patch.address != null) loc.address = String(patch.address || "");
        if (patch.plotNo != null) loc.plotNo = String(patch.plotNo || "");

        if (patch.parentCommunityId !== undefined) {
            loc.parentCommunityId = patch.parentCommunityId || null;
        }

        // ✅ COMMUNITY boundaries
        if (patch.polygon != null) {
            if (!Array.isArray(patch.polygon)) return res.status(400).json({ success: false, message: "polygon must be array" });
            loc.polygon = patch.polygon;
        }

        if (patch.polygons != null) {
            if (!Array.isArray(patch.polygons)) return res.status(400).json({ success: false, message: "polygons must be array of arrays" });
            loc.polygons = patch.polygons;
        }

        if (patch.markers != null) {
            if (!Array.isArray(patch.markers)) return res.status(400).json({ success: false, message: "markers must be array" });
            loc.markers = patch.markers;
        }

        if (patch.meta != null) loc.meta = patch.meta || {};
        if (patch.attendancePolicy != null) loc.attendancePolicy = patch.attendancePolicy || loc.attendancePolicy;

        if (patch.isActive != null) loc.isActive = !!patch.isActive;

        // ✅ enforce correct structure after updates
        if (loc.type === "COMMUNITY") {
            const hasMulti = isPolygons(loc.polygons);
            const hasLegacy = isPolygon(loc.polygon);

            if (!hasMulti && hasLegacy) loc.polygons = [loc.polygon];
            if (!hasLegacy && hasMulti) loc.polygon = loc.polygons?.[0] || [];

            // if lat/lng missing, compute centroid from updated boundary
            if (!Number.isFinite(loc.lat) || !Number.isFinite(loc.lng)) {
                const c = centroidFromCommunityBody({ polygons: loc.polygons, polygon: loc.polygon });
                if (c) {
                    loc.lat = c.lat;
                    loc.lng = c.lng;
                }
            }

            // radius sanity (never 0)
            if (!Number.isFinite(loc.radiusM) || loc.radiusM <= 0) loc.radiusM = 150;
        } else {
            // non-community must have lat/lng
            if (!Number.isFinite(loc.lat) || !Number.isFinite(loc.lng)) {
                return res.status(400).json({ success: false, message: "lat/lng required for non-community locations" });
            }

            // ✅ only clear community-only fields, but keep PLOT polygon if you want plot boundaries
            loc.polygons = [];
            loc.markers = [];

            // For SITE/OFFICE: polygon not needed → clear
            if (loc.type === "SITE" || loc.type === "OFFICE") {
                loc.polygon = [];
            }
        }

        await loc.save();
        if (loc.type === "COMMUNITY") {
            await syncPlotsFromCommunityPolygons({ communityDoc: loc });
        }
        return res.json({ success: true, location: loc });
    } catch (err) {
        console.error(err);
        return res.status(500).json({ success: false, message: "Failed to update location" });
    }
};

export const deactivateLocation = async (req, res) => {
    try {
        const projectId = getProjectIdOptional(req);
        const { id } = req.params;

        const q = { _id: id };
        if (projectId) q.projectId = projectId;

        const loc = await AttendanceLocation.findOne(q);
        if (!loc) return res.status(404).json({ success: false, message: "location not found" });

        loc.isActive = false;
        await loc.save();

        return res.json({ success: true, location: loc });
    } catch (err) {
        console.error(err);
        return res.status(500).json({ success: false, message: "Failed to deactivate location" });
    }
};
