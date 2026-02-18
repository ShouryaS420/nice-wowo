// controllers/infoVideos/publicInfoVideos.controller.js
import InfoVideo from "../../models/InfoVideo.js";
import InfoVideoCategory from "../../models/InfoVideoCategory.js";

const BASE_URL = "https://magneticbyte.com";

const safeAbs = (v) => {
    const s = String(v || "").trim();
    if (!s) return "";
    if (/^https?:\/\//i.test(s)) return s;              // already absolute ✅
    return `${BASE_URL}/${s.replace(/^\//, "")}`;       // make absolute ✅
};

export async function getPublicInfoVideos(req, res) {
    try {
        const categories = await InfoVideoCategory.find({ enabled: true })
            .sort({ order: 1 })
            .lean();

        const videos = await InfoVideo.find({ enabled: true })
            .sort({ order: 1 })
            .lean();

        const grouped = {};
        for (const v of videos) {
            if (!grouped[v.categoryKey]) grouped[v.categoryKey] = [];

            grouped[v.categoryKey].push({
                key: v.key,
                title: v.title,
                subtitle: v.subtitle,
                thumbnailUrl: safeAbs(v.thumbnailUrl),
                urls: {
                    en: safeAbs(v.urls?.en),
                    hi: safeAbs(v.urls?.hi),
                    mr: safeAbs(v.urls?.mr),
                },
            });
        }

        const result = categories.map((c) => ({
            key: c.key,
            title: c.title,
            subtitle: c.subtitle,
            videos: grouped[c.key] || [],
        }));

        return res.json({
            success: true,
            data: {
                header: {
                    title: "Information videos",
                    subtitle: "Watch short guides to understand work, payouts, and system rules",
                },
                categories: result,
            },
        });
    } catch (err) {
        console.error("❌ Public Info Videos Error:", err);
        return res.status(500).json({ success: false, message: "Failed to load info videos" });
    }
}
