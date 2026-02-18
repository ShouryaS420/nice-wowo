import WorkerReferral from "../models/WorkerReferral.js";
import { normalizePhone10 } from "../utils/phone.js";

export async function linkReferralsForMobile({ workerId, mobile10 }) {
    const phone = normalizePhone10(mobile10);
    if (!workerId || !phone) return { linked: 0 };

    // Link any referral rows where this phone was invited
    const res = await WorkerReferral.updateMany(
        {
            referredMobile: phone,
            referredWorkerId: null,
            status: { $in: ["INVITED", "PENDING"] }, // keep safe
        },
        {
            $set: {
                referredWorkerId: workerId,
                appInstalledAt: new Date(), // ✅ this marks "App Installed"
            },
        }
    );

    return { linked: res?.modifiedCount || 0 };
}

/**
 * Mark referral as "App Installed" when B logs in successfully.
 * We use: referredMobile (B mobile) to find existing invites.
 */
export async function markReferralAppInstalledByMobile({ workerId, mobile10 }) {
    const phone = normalizePhone10(mobile10);
    if (!workerId || !phone) return { matched: 0, modified: 0 };

    const res = await WorkerReferral.updateMany(
        {
            referredMobile: phone,
            // only those that are not linked yet
            referredWorkerId: null,
            status: { $in: ["INVITED", "PENDING"] }, // safe states
        },
        {
            $set: {
                referredWorkerId: workerId,
                appInstalledAt: new Date(), // ✅ app-installed (first login)
            },
        }
    );

    return {
        matched: res?.matchedCount ?? 0,
        modified: res?.modifiedCount ?? 0,
    };
}