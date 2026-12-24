import { AsyncLocalStorage } from "node:async_hooks";

/** Set while a sign-in code was asked for by phone: the code goes by SMS and the session is marked phone_otp. */
export const phoneContext = new AsyncLocalStorage<{ phone: string }>();
export const currentPhoneRequest = () => phoneContext.getStore() ?? null;
/** DLT template id for the one-time-code SMS (India); set once the SMS provider registers it. */
export const OTP_TEMPLATE_ID = () => process.env.SMS_DLT_TEMPLATE_OTP ?? "DLT-TEMPLATE-PENDING";
