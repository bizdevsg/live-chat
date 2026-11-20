/**
 * Message length limits shared by the widget, the dashboard and the API DTOs.
 *
 * This file must stay dependency-free: the widget (a Vite SPA) imports it straight from source
 * through the `@solidchat/shared/limits` alias instead of loading the whole CommonJS package.
 *
 * Lengths are JavaScript string lengths (UTF-16 code units) on every side, and the API trims
 * input before validating, so the server never sees a longer string than the client counted.
 * That is why the API limit equals the client limit — no buffer. (It used to be 600 against 512
 * in the widget, which let direct API calls bypass the visible limit by 88 characters.)
 */

/** Longest message a customer can send, in the widget, in pre-chat, and in the API. */
export const CUSTOMER_MESSAGE_MAX = 512;

/** Longest reply an agent can send from the dashboard inbox, and in the API. */
export const AGENT_MESSAGE_MAX = 1000;
