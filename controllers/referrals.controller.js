// controllers/referrals.controller.js
import WorkerReferral from "../models/WorkerReferral.js";
import { normalizePhone10 } from "../utils/phone.js";
import { sendReferralInviteSms, sendReferralReminderSms } from "../services/referralSms.service.js";
import mongoose from "mongoose";

const buildInviteText = ({ referrerName }) => {
    return (
        `TowardsNorth Worker App\n` +
        `Hi! ${referrerName} invited you.\n` +
        `Install app & login with your number.\n` +
        `Link: https://towardsnorth.in/app`
    );
};

const waLink = (mobile10, text) =>
    `https://wa.me/91${mobile10}?text=${encodeURIComponent(text)}`;


export const getMyReferrals = async (req, res) => {
    try {
        const referrerWorkerId = req?.user?._id; // ✅ correct
        if (!referrerWorkerId) {
            return res.status(401).json({ success: false, message: "Unauthorized" });
        }

        const docs = await WorkerReferral.find({ referrerWorkerId })
            .sort({ invitedAt: -1, createdAt: -1 })
            .lean();

        const total = docs.reduce((a, r) => a + Number(r?.stats?.lifetimeEarned || 0), 0);
        const referralEarnings = total;

        const items = docs.map((r) => {
            const policy = r.policy || { activationWorkingDays: 25, perDayRate: 35, capPerDay: 595 };

            const activationDays = Number(policy.activationWorkingDays || 25);
            const workingDaysDone = Number(r?.stats?.workingDaysCount || 0);

            const status = String(r?.status || "INVITED").toUpperCase();

            let nudge = "";
            if (status === "INVITED") nudge = "Invite sent. Waiting for onboarding.";
            if (status === "ONBOARDED") nudge = `Onboarded. Starting tracking soon.`;
            if (status === "TRACKING") nudge = `Tracking: ${workingDaysDone}/${activationDays} working days completed`;
            if (status === "ACTIVE") nudge = "Active. Today's eligibility depends on attendance + safety.";
            if (status === "INACTIVE") nudge = "Inactive referral.";

            return {
                id: String(r._id),
                referredName: r?.referredName || "",
                referredMobile: r?.referredMobile || "",
                status,
                invitedAt: r?.invitedAt || null,

                workingDaysDone,
                policy: {
                    activationWorkingDays: activationDays,
                    perDayRate: Number(policy.perDayRate || 35),
                    capPerDay: Number(policy.capPerDay || 595),
                },

                nudge,
                lastReminderAt: r?.inviteMeta?.lastReminderAt || null,
                lifetimeEarned: Number(r?.stats?.lifetimeEarned || 0),
            };
        });

        return res.json({
            success: true,
            data: {
                summary: { total, referralEarnings },
                items,
            },
        });
    } catch (e) {
        return res.status(500).json({ success: false, message: e?.message || "Server error" });
    }
};

// controllers/referrals.controller.js
export const getReferralById = async (req, res) => {
    try {
        const referrerWorkerId = req?.user?._id; // ✅ correct
        if (!referrerWorkerId) {
            return res.status(401).json({ success: false, message: "Unauthorized" });
        }

        const id = req?.params?.id; // ✅ correct

        // ✅ prevent CastError
        // if (!mongoose.Types.ObjectId.isValid(id)) {
        //     return res.status(400).json({ success: false, message: "Invalid referral id" });
        // }

        const referral = await WorkerReferral.findOne({ _id: id, referrerWorkerId }).lean();
        if (!referral) {
            return res.status(404).json({ success: false, message: "Referral not found" });
        }

        const policy = referral.policy || { activationWorkingDays: 25, perDayRate: 35, capPerDay: 595 };

        const workingDaysDone = Number(referral?.stats?.workingDaysCount || 0);
        const lifetimeEarned = Number(referral?.stats?.lifetimeEarned || 0);

        // These flags are not in schema right now — keep safe defaults
        const onboardingDone = !!referral.onboardingAt;
        const appInstalled = !!referral.referredWorkerId || !!referral.appInstalledAt; // until you track it
        const approved = false;     // until you track it

        const activationDays = Number(policy.activationWorkingDays || 25);
        const isActive =
            String(referral.status || "").toUpperCase() === "ACTIVE" ||
            (onboardingDone && workingDaysDone >= activationDays);

        const eligibleToday = false; // Phase 4H
        const eligibleReason = isActive
            ? "Eligibility depends on attendance + safety. (Sync coming in Phase 4H)"
            : "Not active yet. Complete onboarding + 25 working days.";

        return res.json({
            success: true,
            data: {
                _id: String(referral._id),
                referredName: referral.referredName || "",
                referredMobile: referral.referredMobile || "",
                status: referral.status || "INVITED",
                invitedAt: referral.invitedAt || null,

                appInstalled,
                onboardingDone,
                appInstalled,
                approved,

                workingDaysDone,

                policy: {
                    activationWorkingDays: activationDays,
                    perDayRate: Number(policy.perDayRate || 35),
                    capPerDay: Number(policy.capPerDay || 595),
                },

                eligibleToday,
                eligibleReason,

                lifetimeEarned,

                lastReminderAt: referral?.inviteMeta?.lastReminderAt || null,
            },
        });
    } catch (e) {
        return res.status(500).json({ success: false, message: e?.message || "Server error" });
    }
};

/**
 * Phase 4B:
 * POST /api/referrals/invite
 * body: { name?: string, mobile: string }
 *
 * Rules:
 * - SMS is compulsory (we trigger it here)
 * - No referral code/link UI needed (B is linked later by mobile)
 * - Prevent duplicate invite A->mobile (unique index exists)
 */
export const inviteReferral = async (req, res) => {
    try {
        const referrerWorkerId = req?.user?._id;
        if (!referrerWorkerId) return res.status(401).json({ success: false, message: "Unauthorized" });

        const name = String(req?.body?.name || "").trim();
        const mobile = normalizePhone10(req?.body?.mobile);
        if (!mobile) return res.status(400).json({ success: false, message: "Invalid mobile number" });

        let referral = await WorkerReferral.findOne({ referrerWorkerId, referredMobile: mobile });
        if (!referral) {
            referral = await WorkerReferral.create({
                referrerWorkerId,
                referredMobile: mobile,
                referredName: name,
                status: "INVITED",
                invitedAt: new Date(),
                policy: { activationWorkingDays: 25, perDayRate: 35, capPerDay: 595 },
            });
        }

        const referrerName = String(req?.user?.username || req?.user?.name || "TowardsNorth").trim();
        const messageText = buildInviteText({ referrerName });

        return res.json({
            success: true,
            message: "Invite created. Send via WhatsApp/SMS from app.",
            data: {
                referralId: referral._id,
                referredMobile: referral.referredMobile,
                messageText,
                links: {
                    whatsapp: waLink(mobile, messageText),
                },
            },
        });
    } catch (e) {
        if (String(e?.code) === "11000") return res.status(409).json({ success: false, message: "Already invited" });
        return res.status(500).json({ success: false, message: e?.message || "Server error" });
    }
};

/**
 * Phase 4B:
 * POST /api/referrals/:id/remind
 * Sends reminder SMS to B (compulsory).
 */
export const remindReferral = async (req, res) => {
    try {
        const referrerWorkerId = req?.user?._id;
        if (!referrerWorkerId) return res.status(401).json({ success: false, message: "Unauthorized" });

        const id = req?.params?.id;
        const referral = await WorkerReferral.findOne({ _id: id, referrerWorkerId });
        if (!referral) return res.status(404).json({ success: false, message: "Referral not found" });

        const mobile = normalizePhone10(referral.referredMobile);
        const referrerName = String(req?.user?.username || req?.user?.name || "TowardsNorth").trim();

        const messageText =
            `Reminder from ${referrerName}\n` +
            `Please complete onboarding on TowardsNorth Worker App.\n` +
            `Link: https://towardsnorth.in/app`;

        await WorkerReferral.updateOne({ _id: referral._id }, { $set: { "inviteMeta.lastReminderAt": new Date() } });

        return res.json({
            success: true,
            message: "Reminder prepared. Send via WhatsApp/SMS from app.",
            data: {
                referralId: referral._id,
                referredMobile: mobile,
                messageText,
                links: {
                    whatsapp: waLink(mobile, messageText),
                },
            },
        });
    } catch (e) {
        return res.status(500).json({ success: false, message: e?.message || "Server error" });
    }
};
