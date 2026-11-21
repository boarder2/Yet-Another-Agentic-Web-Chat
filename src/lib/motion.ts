import { ANIMATIONS_SETTING_KEY } from '@/lib/settings/keys';

/**
 * Decorative motion is gated in CSS on `prefers-reduced-motion` and on
 * `data-motion="off"`, which mirrors the synced Animations setting.
 */
export function applyMotion(enabled: boolean) {
  if (enabled) document.documentElement.removeAttribute('data-motion');
  else document.documentElement.setAttribute('data-motion', 'off');
}

export const readMotionEnabled = () =>
  localStorage.getItem(ANIMATIONS_SETTING_KEY) !== 'false';

/** Render-blocking: no entrance animation plays before hydration catches up. */
export const MOTION_BOOT_SCRIPT = `try{if(localStorage.getItem(${JSON.stringify(ANIMATIONS_SETTING_KEY)})==='false')document.documentElement.setAttribute('data-motion','off')}catch(e){}`;

/** Headless UI `<Transition>` props for popovers: swivel open and closed. */
export const swivelTransition = {
  enter: 'swivel-enter',
  enterFrom: 'swivel-from',
  leave: 'swivel-leave',
  leaveTo: 'swivel-from',
} as const;
