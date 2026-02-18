import express from "express";
import {
    adminGetCategories,
    adminCreateCategory,
    adminUpdateCategory,
    adminDeleteCategory,
    adminGetVideos,
    adminCreateVideo,
    adminUpdateVideo,
    adminDeleteVideo,
} from "../controllers/infoVideos/adminInfoVideos.controller.js";

const router = express.Router();

/* Categories */
router.get("/info-videos/categories", adminGetCategories);
router.post("/info-videos/categories", adminCreateCategory);
router.put("/info-videos/categories/:id", adminUpdateCategory);
router.delete("/info-videos/categories/:id", adminDeleteCategory);

/* Videos */
router.get("/info-videos/videos", adminGetVideos);
router.post("/info-videos/videos", adminCreateVideo);
router.put("/info-videos/videos/:id", adminUpdateVideo);
router.delete("/info-videos/videos/:id", adminDeleteVideo);

export default router;
