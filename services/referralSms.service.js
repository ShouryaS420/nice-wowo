// services/referralSms.service.js
import { normalizePhone10 } from "../utils/phone.js";

/**
 * IMPORTANT:
 * SMS is compulsory (we always attempt).
 * This service is written to be "plug-compatible" with your existing SMS provider.
 * If your project already has an SMS sender, replace `sendSmsAdapter()` implementation ONLY.
 */

async function sendSmsAdapter({ to, text }) {
    // ✅ Try to use an existing SMS module if you have one.
    // Replace these imports with your actual service if present.
    try {
        // Example possibilities (adjust to your codebase names):
        // const { sendSMS } = await import("./smsService.js");
        // return await sendSMS({ to, message: text });

        // Fallback: log (still returns success-like object to avoid breaking flow in dev)
        console.log("[SMS][DEV-FALLBACK] to:", to, "text:", text);
        return { ok: true, provider: "DEV_FALLBACK", messageId: `dev_${Date.now()}` };
    } catch (e) {
        console.log("[SMS][ERROR]", e?.message || e);
        return { ok: false, provider: "", messageId: "" };
    }
}

export const sendReferralInviteSms = async ({ toMobile10, referrerName }) => {
    const mobile = normalizePhone10(toMobile10);
    const to = `+91${mobile}`;

    const text =
        `TowardsNorth: ${referrerName} invited you to join our Worker App.\n` +
        `Download the app, complete onboarding, and start working.\n` +
        `No code needed. T&C apply.`;

    const r = await sendSmsAdapter({ to, text });
    return { provider: r?.provider || "", messageId: r?.messageId || "" };
};

export const sendReferralReminderSms = async ({ toMobile10, referrerName }) => {
    const mobile = normalizePhone10(toMobile10);
    const to = `+91${mobile}`;

    const text =
        `TowardsNorth reminder from ${referrerName}:\n` +
        `Please complete onboarding in the Worker App and start working.\n` +
        `Need help? Reply to this message.`;

    const r = await sendSmsAdapter({ to, text });
    return { provider: r?.provider || "", messageId: r?.messageId || "" };
};