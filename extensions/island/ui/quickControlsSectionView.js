/**
 * ui/quickControlsSectionView.js
 *
 * Single responsibility: pluggable quick controls bar inside ExpandedView
 * providing instant volume and screen brightness sliders in a single compact
 * row. Supports showing both side-by-side, either one full-width, or hiding
 * the entire row when disabled (with brightness auto-hiding if unsupported).
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {DEFAULT_OUTPUT_ICON} from '../logic/audioOutputLogic.js';
import {
    DEFAULT_BLUETOOTH_ICON,
    buildBluetoothToggleAccessibleName,
    preparePairedBluetoothDevices,
} from '../logic/bluetoothLogic.js';
import {computeQuickControlsLayout} from '../logic/expandedSectionsLogic.js';
import {isActorAlive, measurePreferredHeight} from './viewUtils.js';

const FALLBACK_ROW_HEIGHT = 42;
const FALLBACK_DRAWER_HEADER_GAP = 10;
const FALLBACK_DRAWER_ITEM_HEIGHT = 32;
const DEFAULT_BRIGHTNESS_ICON = 'display-brightness-symbolic';

export class QuickControlsSectionView {
    constructor(tracker, {
        onVolumeChange,
        onToggleMute,
        onBrightnessChange,
        onSelectOutput,
        onOutputDrawerChanged,
        onToggleBluetoothPower,
        onToggleBluetoothDevice,
        onBluetoothDrawerChanged,
    }) {
        this._tracker = tracker;
        this._onSelectOutput = onSelectOutput;
        this._onOutputDrawerChanged = onOutputDrawerChanged;
        this._onToggleBluetoothPower = onToggleBluetoothPower;
        this._onToggleBluetoothDevice = onToggleBluetoothDevice;
        this._onBluetoothDrawerChanged = onBluetoothDrawerChanged;
        this._syncingVolume = false;
        this._syncingBrightness = false;
        this._volumeEnabled = true;
        this._brightnessEnabled = false;
        this._brightnessAvailable = false;
        this._splitMode = false;
        this._destroyed = false;

        this._outputs = [];
        this._activeOutputId = null;
        this._activeOutputName = '';
        this._activeOutputIcon = DEFAULT_OUTPUT_ICON;
        this._outputDrawerExpanded = false;
        this._drawerItemsScope = null;
        this._lastOutputsKey = '';

        this._btControlState = {
            hasAdapter: false,
            powered: false,
            adapterPending: false,
            devices: [],
        };
        this._btPairedDevices = [];
        this._bluetoothDrawerExpanded = false;
        this._btDrawerItemsScope = null;
        this._lastBtKey = '';

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-card nomon-island-quick-row',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
            this._disposeDrawerItems();
            this._disposeBluetoothDrawerItems();
        });

        this._controlsRow = new St.BoxLayout({
            style_class: 'nomon-island-quick-controls-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        // Volume group
        this._volumeGroup = new St.BoxLayout({
            style_class: 'nomon-island-quick-group',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._muteIcon = new St.Icon({
            style_class: 'nomon-island-quick-icon',
            icon_name: 'audio-volume-medium-symbolic',
        });
        this._muteBtn = new St.Button({
            style_class: 'nomon-island-ctrl-btn nomon-island-quick-btn',
            accessible_name: 'Toggle mute',
            child: this._muteIcon,
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._muteBtn, 'clicked', () => onToggleMute?.());
        this._volumeGroup.add_child(this._muteBtn);

        this._slider = new Slider(0);
        this._slider.x_expand = true;
        this._slider.y_align = Clutter.ActorAlign.CENTER;
        this._slider.accessible_name = 'Volume';
        this._slider.add_style_class_name('nomon-island-slider');
        this._tracker.connect(this._slider, 'notify::value', () => {
            if (this._syncingVolume)
                return;
            onVolumeChange?.(this._slider.value);
        });
        this._volumeGroup.add_child(this._slider);

        this._pctLabel = new St.Label({
            style_class: 'nomon-island-quick-pct',
            text: '0%',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._volumeGroup.add_child(this._pctLabel);

        this._outputToggleIcon = new St.Icon({
            style_class: 'nomon-island-quick-icon nomon-island-output-toggle-icon',
            icon_name: DEFAULT_OUTPUT_ICON,
        });
        this._outputToggleBtn = new St.Button({
            style_class: 'nomon-island-ctrl-btn nomon-island-quick-btn nomon-island-output-toggle-btn',
            accessible_name: 'Switch audio output device',
            child: this._outputToggleIcon,
            reactive: false,
            can_focus: false,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._outputToggleBtn, 'clicked', () => this._toggleOutputDrawer());
        this._volumeGroup.add_child(this._outputToggleBtn);
        this._controlsRow.add_child(this._volumeGroup);

        // Divider shown only when both Volume and Brightness are visible
        this._divider = new St.Widget({
            style_class: 'nomon-island-quick-divider',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._controlsRow.add_child(this._divider);

        // Brightness group
        this._brightnessGroup = new St.BoxLayout({
            style_class: 'nomon-island-quick-group',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });

        this._brightnessIcon = new St.Icon({
            style_class: 'nomon-island-quick-icon nomon-island-quick-brightness-icon',
            icon_name: DEFAULT_BRIGHTNESS_ICON,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._brightnessIconBin = new St.Bin({
            style_class: 'nomon-island-quick-icon-bin',
            child: this._brightnessIcon,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._brightnessGroup.add_child(this._brightnessIconBin);

        this._brightnessSlider = new Slider(0);
        this._brightnessSlider.x_expand = true;
        this._brightnessSlider.y_align = Clutter.ActorAlign.CENTER;
        this._brightnessSlider.accessible_name = 'Brightness';
        this._brightnessSlider.add_style_class_name('nomon-island-slider');
        this._tracker.connect(this._brightnessSlider, 'notify::value', () => {
            if (this._syncingBrightness)
                return;
            onBrightnessChange?.(this._brightnessSlider.value);
        });
        this._brightnessGroup.add_child(this._brightnessSlider);

        this._brightnessPctLabel = new St.Label({
            style_class: 'nomon-island-quick-pct',
            text: '0%',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._brightnessGroup.add_child(this._brightnessPctLabel);
        this._controlsRow.add_child(this._brightnessGroup);

        // Compact Bluetooth drawer toggle (auto-hidden when no adapter is present)
        this._bluetoothToggleIcon = new St.Icon({
            style_class: 'nomon-island-quick-icon nomon-island-bluetooth-toggle-icon',
            icon_name: DEFAULT_BLUETOOTH_ICON,
        });
        this._bluetoothToggleBtn = new St.Button({
            style_class: 'nomon-island-ctrl-btn nomon-island-quick-btn nomon-island-bluetooth-toggle-btn',
            accessible_name: 'Show Bluetooth controls',
            child: this._bluetoothToggleIcon,
            reactive: false,
            can_focus: false,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._bluetoothToggleBtn, 'clicked', () => this._toggleBluetoothDrawer());
        this._controlsRow.add_child(this._bluetoothToggleBtn);

        this.actor.add_child(this._controlsRow);

        // Collapsible inline audio output device list drawer directly beneath the volume row
        this._outputDrawer = new St.BoxLayout({
            style_class: 'nomon-island-audio-drawer',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            visible: false,
        });
        this.actor.add_child(this._outputDrawer);

        // Collapsible inline Bluetooth power + paired-device drawer
        this._bluetoothDrawer = new St.BoxLayout({
            style_class: 'nomon-island-audio-drawer nomon-island-bluetooth-drawer',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            visible: false,
        });
        this.actor.add_child(this._bluetoothDrawer);

        this._syncLayout();
    }

    _disposeBluetoothDrawerItems() {
        if (this._btDrawerItemsScope) {
            this._btDrawerItemsScope.dispose();
            this._btDrawerItemsScope = null;
        }
        if (isActorAlive(this._bluetoothDrawer))
            this._bluetoothDrawer.destroy_all_children();
    }

    _syncBluetoothToggleAccessibleName() {
        if (!isActorAlive(this._bluetoothToggleBtn))
            return;
        const connected = this._btPairedDevices.filter(d => d.connected);
        this._bluetoothToggleBtn.accessible_name = buildBluetoothToggleAccessibleName({
            powered: this._btControlState.powered,
            expanded: this._bluetoothDrawerExpanded,
            connectedCount: connected.length,
            deviceName: connected[0]?.name ?? '',
        });
    }

    _toggleBluetoothDrawer() {
        if (this._destroyed || !isActorAlive(this.actor))
            return;
        if (!this._btControlState.hasAdapter)
            return;

        if (!this._bluetoothDrawerExpanded && this._outputDrawerExpanded)
            this.collapseOutputDrawer({notify: false});

        this._bluetoothDrawerExpanded = !this._bluetoothDrawerExpanded;
        this._bluetoothDrawer.visible = this._bluetoothDrawerExpanded;
        if (this._bluetoothDrawerExpanded)
            this._bluetoothToggleBtn.add_style_class_name('nomon-island-bluetooth-toggle-btn-active');
        else
            this._bluetoothToggleBtn.remove_style_class_name('nomon-island-bluetooth-toggle-btn-active');

        this._syncBluetoothToggleAccessibleName();
        this._onBluetoothDrawerChanged?.(this._bluetoothDrawerExpanded);
    }

    collapseBluetoothDrawer({notify = false} = {}) {
        if (!this._bluetoothDrawerExpanded)
            return false;

        this._bluetoothDrawerExpanded = false;
        if (!this._destroyed && isActorAlive(this._bluetoothDrawer))
            this._bluetoothDrawer.visible = false;
        if (!this._destroyed && isActorAlive(this._bluetoothToggleBtn)) {
            this._bluetoothToggleBtn.remove_style_class_name('nomon-island-bluetooth-toggle-btn-active');
            this._syncBluetoothToggleAccessibleName();
        }
        if (notify)
            this._onBluetoothDrawerChanged?.(false);
        return true;
    }

    collapseDrawers({notify = false} = {}) {
        const audioCollapsed = this.collapseOutputDrawer({notify: false});
        const btCollapsed = this.collapseBluetoothDrawer({notify: false});
        const changed = audioCollapsed || btCollapsed;
        if (changed && notify) {
            this._onOutputDrawerChanged?.(false);
            this._onBluetoothDrawerChanged?.(false);
        }
        return changed;
    }

    _rebuildBluetoothDrawer() {
        if (this._destroyed || !isActorAlive(this._bluetoothDrawer))
            return;

        this._disposeBluetoothDrawerItems();
        if (!this._btControlState.hasAdapter)
            return;

        this._btDrawerItemsScope = this._tracker.createScope();
        const powered = Boolean(this._btControlState.powered);
        const adapterPending = Boolean(this._btControlState.adapterPending);

        // Drawer header with adapter power toggle button
        const headerRow = new St.BoxLayout({
            style_class: 'nomon-island-bluetooth-drawer-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        headerRow.add_child(new St.Label({
            style_class: 'nomon-island-bluetooth-drawer-title',
            text: 'Bluetooth',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const powerBtn = new St.Button({
            style_class: powered
                ? 'nomon-island-bluetooth-power-btn nomon-island-bluetooth-power-btn-active'
                : 'nomon-island-bluetooth-power-btn',
            label: adapterPending ? '…' : (powered ? 'On' : 'Off'),
            accessible_name: adapterPending
                ? 'Bluetooth power change pending'
                : (powered ? 'Turn Bluetooth off' : 'Turn Bluetooth on'),
            reactive: !adapterPending,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._btDrawerItemsScope.connect(powerBtn, 'clicked', () => {
            if (!this._btControlState.adapterPending)
                this._onToggleBluetoothPower?.(!this._btControlState.powered);
        });
        headerRow.add_child(powerBtn);
        this._bluetoothDrawer.add_child(headerRow);

        if (this._btPairedDevices.length === 0) {
            this._bluetoothDrawer.add_child(new St.Label({
                style_class: 'nomon-island-bluetooth-empty-label',
                text: powered ? 'No paired devices' : 'Bluetooth is off',
                x_expand: true,
            }));
            return;
        }

        for (const device of this._btPairedDevices) {
            const rowContent = new St.BoxLayout({
                style_class: 'nomon-island-audio-device-row',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            rowContent.add_child(new St.Icon({
                style_class: 'nomon-island-audio-device-icon',
                icon_name: device.iconName,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const nameLabel = new St.Label({
                style_class: 'nomon-island-audio-device-label',
                text: device.name,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            rowContent.add_child(nameLabel);
            if (device.pending) {
                rowContent.add_child(new St.Label({
                    style_class: 'nomon-island-bluetooth-pending-label',
                    text: '…',
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            } else if (device.connected) {
                rowContent.add_child(new St.Icon({
                    style_class: 'nomon-island-audio-device-check',
                    icon_name: 'object-select-symbolic',
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }

            const btn = new St.Button({
                style_class: device.connected
                    ? 'nomon-island-audio-device-btn nomon-island-audio-device-btn-active'
                    : 'nomon-island-audio-device-btn',
                accessible_name: device.accessibleName,
                child: rowContent,
                reactive: !device.pending && powered,
                can_focus: true,
                x_expand: true,
            });
            this._btDrawerItemsScope.connect(btn, 'clicked', () => {
                if (!device.pending && this._btControlState.powered)
                    this._onToggleBluetoothDevice?.(device.path, !device.connected);
            });
            this._bluetoothDrawer.add_child(btn);
        }
    }

    updateBluetooth(controlState = {}) {
        if (this._destroyed || !isActorAlive(this.actor))
            return false;

        const hasAdapter = Boolean(controlState?.hasAdapter);
        const powered = Boolean(controlState?.powered);
        const adapterPending = Boolean(controlState?.adapterPending);
        const pairedDevices = preparePairedBluetoothDevices(controlState?.devices ?? []);

        const prevRowCount = this._btPairedDevices.length;
        this._btControlState = {
            hasAdapter,
            powered,
            adapterPending,
            devices: Array.isArray(controlState?.devices) ? controlState.devices : [],
        };
        this._btPairedDevices = pairedDevices;

        this._bluetoothToggleBtn.visible = hasAdapter;
        this._bluetoothToggleBtn.reactive = hasAdapter;
        this._bluetoothToggleBtn.can_focus = hasAdapter;
        this._bluetoothToggleIcon.icon_name = powered
            ? DEFAULT_BLUETOOTH_ICON
            : 'bluetooth-disabled-symbolic';
        this._syncBluetoothToggleAccessibleName();

        let layoutChanged = false;
        if (!hasAdapter && this._bluetoothDrawerExpanded)
            layoutChanged = this.collapseBluetoothDrawer({notify: false});

        const btKey = `${hasAdapter ? 1 : 0}|${powered ? 1 : 0}|${adapterPending ? 1 : 0}|` +
            pairedDevices.map(d => `${d.path}:${d.name}:${d.iconName}:${d.connected ? 1 : 0}:${d.pending ? 1 : 0}`).join(';');
        if (btKey !== this._lastBtKey) {
            this._lastBtKey = btKey;
            this._rebuildBluetoothDrawer();
            if (this._bluetoothDrawerExpanded && prevRowCount !== pairedDevices.length)
                layoutChanged = true;
        }

        if (this._syncLayout())
            layoutChanged = true;
        return layoutChanged;
    }

    _disposeDrawerItems() {
        if (this._drawerItemsScope) {
            this._drawerItemsScope.dispose();
            this._drawerItemsScope = null;
        }
        if (isActorAlive(this._outputDrawer))
            this._outputDrawer.destroy_all_children();
    }

    _syncOutputToggleAccessibleName() {
        if (!isActorAlive(this._outputToggleBtn))
            return;
        const devicePart = this._activeOutputName ? `: ${this._activeOutputName}` : '';
        this._outputToggleBtn.accessible_name = this._outputDrawerExpanded
            ? `Hide audio output devices (current${devicePart})`
            : `Show audio output devices (current${devicePart})`;
    }

    _toggleOutputDrawer() {
        if (this._destroyed || !isActorAlive(this.actor))
            return;
        if (!this._volumeEnabled || this._outputs.length < 2)
            return;

        if (!this._outputDrawerExpanded && this._bluetoothDrawerExpanded)
            this.collapseBluetoothDrawer({notify: false});

        this._outputDrawerExpanded = !this._outputDrawerExpanded;
        this._outputDrawer.visible = this._outputDrawerExpanded;
        if (this._outputDrawerExpanded)
            this._outputToggleBtn.add_style_class_name('nomon-island-output-toggle-btn-active');
        else
            this._outputToggleBtn.remove_style_class_name('nomon-island-output-toggle-btn-active');

        this._syncOutputToggleAccessibleName();
        this._onOutputDrawerChanged?.(this._outputDrawerExpanded);
    }

    collapseOutputDrawer({notify = false} = {}) {
        if (!this._outputDrawerExpanded)
            return false;

        this._outputDrawerExpanded = false;
        if (!this._destroyed && isActorAlive(this._outputDrawer))
            this._outputDrawer.visible = false;
        if (!this._destroyed && isActorAlive(this._outputToggleBtn)) {
            this._outputToggleBtn.remove_style_class_name('nomon-island-output-toggle-btn-active');
            this._syncOutputToggleAccessibleName();
        }
        if (notify)
            this._onOutputDrawerChanged?.(false);
        return true;
    }

    setVisible(visible) {
        if (!visible)
            this.collapseDrawers({notify: false});
    }

    _rebuildOutputDrawer() {
        if (this._destroyed || !isActorAlive(this._outputDrawer))
            return;

        this._disposeDrawerItems();
        if (this._outputs.length < 2)
            return;

        this._drawerItemsScope = this._tracker.createScope();
        for (const device of this._outputs) {
            const isActive = Boolean(device.active);
            const rowContent = new St.BoxLayout({
                style_class: 'nomon-island-audio-device-row',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            rowContent.add_child(new St.Icon({
                style_class: 'nomon-island-audio-device-icon',
                icon_name: device.iconName || DEFAULT_OUTPUT_ICON,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const nameLabel = new St.Label({
                style_class: 'nomon-island-audio-device-label',
                text: device.name,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            rowContent.add_child(nameLabel);
            rowContent.add_child(new St.Icon({
                style_class: 'nomon-island-audio-device-check',
                icon_name: 'object-select-symbolic',
                y_align: Clutter.ActorAlign.CENTER,
                visible: isActive,
            }));

            const btn = new St.Button({
                style_class: isActive
                    ? 'nomon-island-audio-device-btn nomon-island-audio-device-btn-active'
                    : 'nomon-island-audio-device-btn',
                accessible_name: isActive
                    ? `${device.name} (active audio output)`
                    : `Switch audio output to ${device.name}`,
                child: rowContent,
                reactive: true,
                can_focus: true,
                x_expand: true,
            });
            this._drawerItemsScope.connect(btn, 'clicked', () => {
                this._onSelectOutput?.(device.id);
                this.collapseOutputDrawer({notify: true});
            });
            this._outputDrawer.add_child(btn);
        }
    }

    _syncLayout() {
        if (this._destroyed || !isActorAlive(this.actor))
            return false;

        const layout = computeQuickControlsLayout({
            volumeEnabled: this._volumeEnabled,
            brightnessEnabled: this._brightnessEnabled,
            brightnessAvailable: this._brightnessAvailable,
        });

        let drawerCollapsed = false;
        if (!layout.showVolume && this._outputDrawerExpanded)
            drawerCollapsed = this.collapseOutputDrawer({notify: false});

        const visible = layout.visible || this._btControlState.hasAdapter;
        const changed =
            this.actor.visible !== visible ||
            this._volumeGroup.visible !== layout.showVolume ||
            this._brightnessGroup.visible !== layout.showBrightness ||
            this._splitMode !== layout.split ||
            drawerCollapsed;

        this._volumeGroup.visible = layout.showVolume;
        this._brightnessGroup.visible = layout.showBrightness;
        this._divider.visible = layout.split;
        this.actor.visible = visible;
        this._splitMode = layout.split;

        if (layout.split)
            this.actor.add_style_class_name('nomon-island-quick-row-split');
        else
            this.actor.remove_style_class_name('nomon-island-quick-row-split');

        return changed;
    }

    updateVolume({
        available,
        level,
        percentage,
        iconName,
        activeOutputId = null,
        activeOutputName = '',
        activeOutputIcon = DEFAULT_OUTPUT_ICON,
        outputs = [],
    }) {
        if (this._destroyed || !isActorAlive(this.actor))
            return false;

        this._muteBtn.reactive = available;
        this._slider.reactive = available;
        this._muteIcon.icon_name = iconName;
        this._muteBtn.accessible_name = !available
            ? 'Toggle mute'
            : iconName === 'audio-volume-muted-symbolic'
                ? 'Unmute audio'
                : 'Mute audio';
        this._pctLabel.text = `${percentage}%`;

        this._syncingVolume = true;
        this._slider.value = level;
        this._syncingVolume = false;

        const prevOutputCount = this._outputs.length;
        const nextOutputs = Array.isArray(outputs) ? outputs : [];
        const hasMultiple = Boolean(available) && nextOutputs.length >= 2;
        this._outputs = nextOutputs;
        this._activeOutputId = activeOutputId;
        this._activeOutputName = activeOutputName || '';
        this._activeOutputIcon = activeOutputIcon || DEFAULT_OUTPUT_ICON;

        this._outputToggleIcon.icon_name = this._activeOutputIcon;
        this._outputToggleBtn.visible = hasMultiple;
        this._outputToggleBtn.reactive = hasMultiple;
        this._outputToggleBtn.can_focus = hasMultiple;
        this._syncOutputToggleAccessibleName();

        let layoutChanged = false;
        if (!hasMultiple && this._outputDrawerExpanded)
            layoutChanged = this.collapseOutputDrawer({notify: false});

        const outputsKey = nextOutputs
            .map(d => `${d.id}:${d.name}:${d.iconName}:${d.active ? 1 : 0}`)
            .join('|');
        if (outputsKey !== this._lastOutputsKey) {
            this._lastOutputsKey = outputsKey;
            this._rebuildOutputDrawer();
            if (this._outputDrawerExpanded && prevOutputCount !== nextOutputs.length)
                layoutChanged = true;
        }

        return layoutChanged;
    }

    updateBrightness({available, level = 0, percentage = 0, iconName = DEFAULT_BRIGHTNESS_ICON} = {}) {
        if (this._destroyed || !isActorAlive(this.actor))
            return false;

        const isAvailable = Boolean(available);
        this._brightnessAvailable = isAvailable;
        this._brightnessSlider.reactive = isAvailable;
        this._brightnessIcon.icon_name = iconName || DEFAULT_BRIGHTNESS_ICON;
        this._brightnessPctLabel.text = `${percentage}%`;

        this._syncingBrightness = true;
        this._brightnessSlider.value = level;
        this._syncingBrightness = false;

        return this._syncLayout();
    }

    setControlsEnabled({volume, brightness} = {}) {
        if (volume !== undefined)
            this._volumeEnabled = Boolean(volume);
        if (brightness !== undefined)
            this._brightnessEnabled = Boolean(brightness);
        return this._syncLayout();
    }

    setSectionEnabled(enabled) {
        this._volumeEnabled = Boolean(enabled);
        return this._syncLayout();
    }

    getPreferredHeight(forWidth = -1) {
        if (this._destroyed || !isActorAlive(this.actor) || !this.actor.visible)
            return 0;

        let fallback = FALLBACK_ROW_HEIGHT;
        if (this._outputDrawerExpanded && this._outputDrawer.visible) {
            fallback += FALLBACK_DRAWER_HEADER_GAP +
                this._outputs.length * FALLBACK_DRAWER_ITEM_HEIGHT;
        } else if (this._bluetoothDrawerExpanded && this._bluetoothDrawer.visible) {
            const btRows = Math.max(1, this._btPairedDevices.length) + 1;
            fallback += FALLBACK_DRAWER_HEADER_GAP + btRows * FALLBACK_DRAWER_ITEM_HEIGHT;
        }
        return measurePreferredHeight(this.actor, fallback, {forWidth});
    }
}
