import express from "express";
import { getPublicInfoVideos } from "../controllers/infoVideos/publicInfoVideos.controller.js";

const router = express.Router();

// Worker App – Info Videos
router.get("/info-videos", getPublicInfoVideos);

export default router;
