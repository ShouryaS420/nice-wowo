import InfoVideo from "../../models/InfoVideo.js";
import InfoVideoCategory from "../../models/InfoVideoCategory.js";
import { nanoid } from "nanoid";

/* ================= HELPERS ================= */

function safeStr(v) {
    return String(v ?? "").trim();
}

function slugify(input) {
    const s = safeStr(input).toLowerCase();
    // keep letters/numbers, convert spaces to underscores
    const cleaned = s
        .replace(/['"]/g, "")
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
    return cleaned || "item";
}

async function generateUniqueKey({ base, model, field = "key", tries = 10 }) {
    const baseSlug = slugify(base);
    for (let i = 0; i < tries; i++) {
        const suffix = nanoid(6).toLowerCase();
        const key = `${baseSlug}_${suffix}`;
        const exists = await model.findOne({ [field]: key }).select("_id");
        if (!exists) return key;
    }
    // fallback (extremely unlikely)
    return `${baseSlug}_${nanoid(10).toLowerCase()}`;
}

/* ================= CATEGORY ================= */

// GET all categories
export async function adminGetCategories(req, res) {
    const items = await InfoVideoCategory.find().sort({ order: 1 });
    res.json({ success: true, items });
}

// CREATE category (✅ key auto-generated)
export async function adminCreateCategory(req, res) {
    const title = safeStr(req.body?.title);
    const subtitle = safeStr(req.body?.subtitle);
    const order = Number(req.body?.order) || 0;

    if (!title) {
        return res.status(400).json({ success: false, message: "Title is required" });
    }

    const key = await generateUniqueKey({
        base: title,
        model: InfoVideoCategory,
        field: "key",
    });

    const item = await InfoVideoCategory.create({
        key,
        title,
        subtitle,
        order,
        enabled: true,
    });

    res.json({ success: true, item });
}

// UPDATE category
export async function adminUpdateCategory(req, res) {
    const { id } = req.params;
    const patch = req.body || {};

    // ✅ do not allow key updates
    if ("key" in patch) delete patch.key;

    const item = await InfoVideoCategory.findByIdAndUpdate(
        id,
        { $set: patch },
        { new: true }
    );

    if (!item) {
        return res.status(404).json({ success: false, message: "Category not found" });
    }

    res.json({ success: true, item });
}

// DELETE category (and its videos)
export async function adminDeleteCategory(req, res) {
    const { id } = req.params;

    const cat = await InfoVideoCategory.findById(id);
    if (!cat) {
        return res.status(404).json({ success: false, message: "Category not found" });
    }

    await InfoVideo.deleteMany({ categoryKey: cat.key });
    await InfoVideoCategory.findByIdAndDelete(id);

    res.json({ success: true });
}

/* ================= VIDEOS ================= */

// GET videos (optionally by category)
export async function adminGetVideos(req, res) {
    const { categoryKey } = req.query;

    const q = {};
    if (categoryKey) q.categoryKey = categoryKey;

    const items = await InfoVideo.find(q).sort({ order: 1 });
    res.json({ success: true, items });
}

// CREATE video (✅ key auto-generated)
export async function adminCreateVideo(req, res) {
    const categoryKey = safeStr(req.body?.categoryKey);
    const title = safeStr(req.body?.title);
    const subtitle = safeStr(req.body?.subtitle);
    const order = Number(req.body?.order) || 0;

    if (!categoryKey) {
        return res.status(400).json({ success: false, message: "categoryKey is required" });
    }
    if (!title) {
        return res.status(400).json({ success: false, message: "title is required" });
    }

    // ensure category exists
    const cat = await InfoVideoCategory.findOne({ key: categoryKey }).select("_id key");
    if (!cat) {
        return res.status(400).json({ success: false, message: "Invalid categoryKey" });
    }

    const key = await generateUniqueKey({
        base: title,
        model: InfoVideo,
        field: "key",
    });

    const item = await InfoVideo.create({
        key,
        categoryKey,
        title,
        subtitle,
        order,
        enabled: true,
        thumbnailUrl: "",
        urls: { en: "", hi: "", mr: "" },
    });

    res.json({ success: true, item });
}

// UPDATE video
export async function adminUpdateVideo(req, res) {
    const { id } = req.params;
    const patch = req.body || {};

    // ✅ do not allow key updates
    if ("key" in patch) delete patch.key;

    const item = await InfoVideo.findByIdAndUpdate(
        id,
        { $set: patch },
        { new: true }
    );

    if (!item) {
        return res.status(404).json({ success: false, message: "Video not found" });
    }

    res.json({ success: true, item });
}

// DELETE video
export async function adminDeleteVideo(req, res) {
    const { id } = req.params;
    await InfoVideo.findByIdAndDelete(id);
    res.json({ success: true });
}
