/**
 * extensions/salah/logic/salahFormatLogic.js
 *
 * Re-exports shared pure prayer time local-formatting and calculation-config
 * reading helpers from `shared/salah/salahFormatLogic.js`.
 * Zero GI, UI, or service imports.
 */

export {
    formatLocalPrayerTime,
    readSalahCalcConfig,
} from '../../../shared/salah/salahFormatLogic.js';
