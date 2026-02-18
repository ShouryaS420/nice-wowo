// services/referralAttribution.service.js
import WorkerReferral from "../models/WorkerReferral.js";
import { normalizePhone10 } from "../utils/phone.js";

/**
 * Phase 4C — Attribution (NO code/link UI)
 *
 * Goal:
 * - When Worker B logs in / is created / completes onboarding,
 *   we automatically link B to the referral using B.mobile (10 digit).
 *
 * Behavior:
 * - Find the latest valid referral where:
 *   referredMobile == B.mobile
 *   referredWorkerId is null
 *   status in [INVITED, ONBOARDED, TRACKING] (not INACTIVE)
 *   flags.blocked != true
 * - Atomically set referredWorkerId, onboardingAt, and status => ONBOARDED
 */
export async function tryLinkReferralByMobile({ workerId, workerMobile }) {
    const mobile10 = normalizePhone10(workerMobile);
    if (!workerId || !mobile10) return { linked: false, reason: "MISSING_INPUT" };

    // Prefer most recent invite; you can change sort to invitedAt asc if needed.
    const now = new Date();

    const referral = await WorkerReferral.findOneAndUpdate(
        {
            referredMobile: mobile10,
            referredWorkerId: null,
            status: { $in: ["INVITED", "ONBOARDED", "TRACKING"] },
            $or: [{ "flags.blocked": { $exists: false } }, { "flags.blocked": false }],
        },
        {
            $set: {
                referredWorkerId: workerId,
                onboardingAt: now,
                status: "ONBOARDED",
            },
        },
        {
            new: true,
            sort: { invitedAt: -1, createdAt: -1 },
        }
    );

    if (!referral) return { linked: false, reason: "NO_MATCH" };
    return { linked: true, referralId: referral._id };
}