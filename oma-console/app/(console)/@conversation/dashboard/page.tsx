/** Mounts the shared workspace conversation beside the campaigns page when a link opens it, such as "New campaign". */

export { default } from "../workspace-page";

// The shell leaves this slot unrendered until `?chat` asks for it, so it can't be checked for instant navigation.
export const instant = false;
