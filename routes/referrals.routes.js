// routes/referrals.routes.js
import express from "express";
import {
    inviteReferral,
    remindReferral,
    getReferralById,
    getMyReferrals,
} from "../controllers/referrals.controller.js";
import { isVendorAuthenticated } from "../middleware/vendorUserAuth.js";

const router = express.Router();

// ✅ STATIC routes FIRST (so they don't get captured by "/:id")
router.get("/my", isVendorAuthenticated, getMyReferrals);
router.get("/:id", isVendorAuthenticated, getReferralById);

// ✅ PARAM routes LAST
router.post("/:id/remind", isVendorAuthenticated, remindReferral);
router.post("/invite", isVendorAuthenticated, inviteReferral);

export default router;