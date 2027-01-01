/**
 * ui/quickControlsSectionView.js
 *
 * Single responsibility: pluggable quick controls card inside ExpandedView
 * pairing Volume + Microphone side-by-side on the audio row, full-width
 * screen brightness below it, and hosting inline collapsible drawers for
 * audio devices plus header-mounted Bluetooth, Wi-Fi, and Power Profile
 * triggers.
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {
    APP_MUTED_ICON,
    DEFAULT_APP_STREAM_ICON,
    buildAppMixerToggleAccessibleName,
    buildAppStreamStructureKey,
} from '../logic/appMixerLogic.js';
import {
    DEFAULT_INPUT_ICON,
    MIC_MUTED_ICON,
    buildInputToggleAccessibleName,
    buildMicMuteAccessibleName,
} from '../logic/audioInputLogic.js';
import {DEFAULT_OUTPUT_ICON} from '../logic/audioOutputLogic.js';
import {
    DEFAULT_BLUETOOTH_ICON,
    buildBluetoothToggleAccessibleName,
    preparePairedBluetoothDevices,
} from '../logic/bluetoothLogic.js';
import {computeQuickControlsLayout} from '../logic/expandedSectionsLogic.js';
import {
    DEFAULT_POWER_PROFILE_ICON,
    buildPowerProfileToggleAccessibleName,
    formatPerformanceDegradedReason,
    preparePowerProfiles,
    resolvePowerProfileIcon,
} from '../logic/powerProfileLogic.js';
import {
    WIFI_OFFLINE_ICON,
    buildWifiToggleAccessibleName,
    prepareWifiNetworks,
    resolveWifiStatusIcon,
} from '../logic/wifiLogic.js';
import {isActorAlive, measurePreferredHeight} from './viewUtils.js';

const FALLBACK_ROW_HEIGHT = 44;
const FALLBACK_BRIGHTNESS_ROW_HEIGHT = 36;
const FALLBACK_DRAWER_HEADER_GAP = 10;
const FALLBACK_DRAWER_ITEM_HEIGHT = 32;
const FALLBACK_APP_MIXER_ITEM_HEIGHT = 46;
const MAX_VISIBLE_APP_MIXER_ROWS = 5;
const DEFAULT_BRIGHTNESS_ICON = 'display-brightness-symbolic';
const NIGHT_LIGHT_ICON = 'night-light-symbolic';

export class QuickControlsSectionView {
    constructor(tracker, {
        onVolumeChange,
        onToggleMute,
        onToggleMicMute,
        onBrightnessChange,
        onToggleNightLight,
        onSelectOutput,
        onOutputDrawerChanged,
        onSelectInput,
        onInputDrawerChanged,
        onSetAppVolume,
        onToggleAppMute,
        onAppMixerDrawerChanged,
        showAppVolumeMixer = true,
        onToggleBluetoothPower,
        onToggleBluetoothDevice,
        onBluetoothDrawerChanged,
        onToggleWifiPower,
        onRefreshWifi,
        onSelectWifiNetwork,
        onDisconnectWifi,
        onOpenWifiSettings,
        onWifiDrawerChanged,
        onSelectPowerProfile,
        onPowerProfileDrawerChanged,
    }) {
        this._tracker = tracker;
        this._onSelectOutput = onSelectOutput;
        this._onOutputDrawerChanged = onOutputDrawerChanged;
        this._onSelectInput = onSelectInput;
        this._onInputDrawerChanged = onInputDrawerChanged;
        this._onSetAppVolume = onSetAppVolume;
        this._onToggleAppMute = onToggleAppMute;
        this._onAppMixerDrawerChanged = onAppMixerDrawerChanged;
        this._showAppVolumeMixer = Boolean(showAppVolumeMixer);
        this._onToggleBluetoothPower = onToggleBluetoothPower;
        this._onToggleBluetoothDevice = onToggleBluetoothDevice;
        this._onBluetoothDrawerChanged = onBluetoothDrawerChanged;
        this._onToggleWifiPower = onToggleWifiPower;
        this._onRefreshWifi = onRefreshWifi;
        this._onSelectWifiNetwork = onSelectWifiNetwork;
        this._onDisconnectWifi = onDisconnectWifi;
        this._onOpenWifiSettings = onOpenWifiSettings;
        this._onWifiDrawerChanged = onWifiDrawerChanged;
        this._onSelectPowerProfile = onSelectPowerProfile;
        this._onPowerProfileDrawerChanged = onPowerProfileDrawerChanged;
        this._syncingVolume = false;
        this._syncingBrightness = false;
        this._volumeEnabled = true;
        this._volumeAvailable = false;
        this._brightnessEnabled = false;
        this._brightnessAvailable = false;
        this._micAvailable = false;
        this._micMuted = true;
        this._nightLightAvailable = false;
        this._nightLightEnabled = false;
        this._splitMode = false;
        this._destroyed = false;

        this._outputs = [];
        this._activeOutputId = null;
        this._activeOutputName = '';
        this._activeOutputIcon = DEFAULT_OUTPUT_ICON;
        this._outputDrawerExpanded = false;
        this._drawerItemsScope = null;
        this._lastOutputsKey = '';
        this._lastOutputsRef = null;

        this._inputs = [];
        this._activeInputId = null;
        this._activeInputName = '';
        this._activeInputIcon = DEFAULT_INPUT_ICON;
        this._inputDrawerExpanded = false;
        this._inputDrawerItemsScope = null;
        this._lastInputsKey = '';
        this._lastInputsRef = null;

        this._appStreams = [];
        this._appMixerDrawerExpanded = false;
        this._appMixerDrawerItemsScope = null;
        this._appStreamRows = new Map();
        this._syncingAppStreamIds = new Set();
        this._lastAppStreamsStructureKey = '';

        this._btControlState = {
            hasAdapter: false,
            powered: false,
            adapterPending: false,
            devices: [],
            lastError: null,
        };
        this._btPairedDevices = [];
        this._bluetoothDrawerExpanded = false;
        this._btDrawerItemsScope = null;
        this._lastBtKey = '';
        this._btErrorMessage = '';
        this._btErrorTimestamp = 0;
        this._btErrorTimerId = 0;

        this._wifiControlState = {
            available: false,
            hardwareEnabled: true,
            enabled: false,
            connected: false,
            powerPending: false,
            scanning: false,
            activeApPath: '',
            activeSsid: '',
            strength: 0,
            iconName: WIFI_OFFLINE_ICON,
            accessPoints: [],
            savedConnections: [],
            pendingApPath: '',
            pendingConnectionPath: '',
            disconnectPending: false,
        };
        this._wifiNetworks = [];
        this._wifiDrawerExpanded = false;
        this._wifiDrawerDirty = false;
        this._wifiDrawerItemsScope = null;
        this._lastWifiKey = '';

        this._powerProfileState = {
            available: false,
            activeProfile: '',
            profiles: [],
            performanceDegraded: '',
            pendingProfile: '',
        };
        this._powerProfiles = [];
        this._powerProfileDrawerExpanded = false;
        this._powerProfileDrawerItemsScope = null;
        this._lastPowerProfileKey = '';

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-card nomon-island-quick-row',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.START,
        });
        this._tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
            this._disposeDrawerItems();
            this._disposeInputDrawerItems();
            this._disposeAppMixerDrawerItems();
            this._disposeBluetoothDrawerItems();
            this._clearBluetoothError({rebuild: false, notify: false});
            this._disposeWifiDrawerItems();
            this._disposePowerProfileDrawerItems();
        });

        this._controlsRow = new St.BoxLayout({
            style_class: 'nomon-island-quick-controls-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        // Volume capsule slider (embedded mute icon on left, zero percentage clutter)
        this._volumeGroup = new St.BoxLayout({
            style_class: 'nomon-island-quick-group',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._volumeCapsule = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style_class: 'nomon-island-capsule-slider-wrap',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._slider = new Slider(0);
        this._slider.x_expand = true;
        this._slider.y_align = Clutter.ActorAlign.CENTER;
        this._slider.accessible_name = 'Volume';
        this._slider.add_style_class_name('nomon-island-slider');
        this._slider.add_style_class_name('nomon-island-capsule-slider');
        this._tracker.connect(this._slider, 'notify::value', () => {
            if (this._syncingVolume)
                return;
            onVolumeChange?.(this._slider.value);
        });
        this._volumeCapsule.add_child(this._slider);

        this._muteIcon = new St.Icon({
            style_class: 'nomon-island-quick-icon',
            icon_name: 'audio-volume-medium-symbolic',
        });
        this._muteBtn = new St.Button({
            style_class: 'nomon-island-capsule-icon-btn',
            accessible_name: 'Toggle mute',
            child: this._muteIcon,
            reactive: true,
            can_focus: true,
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._muteBtn, 'clicked', () => onToggleMute?.());
        this._tracker.connect(this._muteBtn, 'button-press-event', (_actor, event) => {
            if (event?.get_button?.() === 3 && this._outputs.length >= 2) {
                this._toggleOutputDrawer();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._volumeCapsule.add_child(this._muteBtn);

        this._outputToggleIcon = new St.Icon({
            style_class: 'nomon-island-quick-icon nomon-island-output-toggle-icon',
            icon_name: 'pan-down-symbolic',
        });
        this._outputToggleBtn = new St.Button({
            style_class: 'nomon-island-capsule-icon-btn nomon-island-output-toggle-btn',
            accessible_name: 'Switch audio output device',
            child: this._outputToggleIcon,
            reactive: false,
            can_focus: false,
            visible: false,
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._outputToggleBtn, 'clicked', () => this._toggleOutputDrawer());
        this._volumeCapsule.add_child(this._outputToggleBtn);
        this._volumeGroup.add_child(this._volumeCapsule);

        this._appMixerToggleIcon = new St.Icon({
            style_class: 'nomon-island-quick-icon nomon-island-app-mixer-toggle-icon',
            icon_name: 'multimedia-volume-control-symbolic',
        });
        this._appMixerToggleBtn = new St.Button({
            style_class: 'nomon-island-ctrl-btn nomon-island-quick-side-btn nomon-island-app-mixer-toggle-btn',
            accessible_name: buildAppMixerToggleAccessibleName({expanded: false, count: 0}),
            child: this._appMixerToggleIcon,
            reactive: false,
            can_focus: false,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._appMixerToggleBtn, 'clicked', () => this._toggleAppMixerDrawer());
        this._volumeGroup.add_child(this._appMixerToggleBtn);
        this._controlsRow.add_child(this._volumeGroup);

        // Compact microphone mute toggle + visible input device switcher chevron (when 2+ inputs exist)
        this._micGroup = new St.BoxLayout({
            style_class: 'nomon-island-mic-actions',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._micRow = this._micGroup;

        this._micMuteIcon = new St.Icon({
            style_class: 'nomon-island-quick-icon',
            icon_name: MIC_MUTED_ICON,
        });
        this._micMuteBtn = new St.Button({
            style_class: 'nomon-island-ctrl-btn nomon-island-quick-side-btn nomon-island-mic-mute-btn',
            accessible_name: buildMicMuteAccessibleName({available: false, muted: true}),
            child: this._micMuteIcon,
            reactive: false,
            can_focus: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._micMuteBtn, 'clicked', () => onToggleMicMute?.());
        this._tracker.connect(this._micMuteBtn, 'button-press-event', (_actor, event) => {
            if (event?.get_button?.() === 3 && this._inputs.length >= 2) {
                this._toggleInputDrawer();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._micGroup.add_child(this._micMuteBtn);

        this._inputToggleIcon = new St.Icon({
            style_class: 'nomon-island-quick-icon nomon-island-input-toggle-icon',
            icon_name: 'pan-down-symbolic',
        });
        this._inputToggleBtn = new St.Button({
            style_class: 'nomon-island-ctrl-btn nomon-island-quick-side-btn nomon-island-input-toggle-btn',
            accessible_name: buildInputToggleAccessibleName({expanded: false, activeInputName: ''}),
            child: this._inputToggleIcon,
            reactive: false,
            can_focus: false,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._inputToggleBtn, 'clicked', () => this._toggleInputDrawer());
        this._micGroup.add_child(this._inputToggleBtn);
        this._controlsRow.add_child(this._micGroup);

        this.actor.add_child(this._controlsRow);

        // Collapsible inline audio output device list drawer directly beneath the audio row
        this._outputDrawer = new St.BoxLayout({
            style_class: 'nomon-island-audio-drawer',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            visible: false,
        });
        this.actor.add_child(this._outputDrawer);

        // Collapsible inline audio input device list drawer directly beneath the audio row
        this._inputDrawer = new St.BoxLayout({
            style_class: 'nomon-island-audio-drawer nomon-island-input-drawer',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            visible: false,
        });
        this.actor.add_child(this._inputDrawer);

        // Collapsible inline per-application audio mixer drawer directly beneath the audio row
        this._appMixerDrawer = new St.BoxLayout({
            style_class: 'nomon-island-audio-drawer nomon-island-app-mixer-drawer',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            visible: false,
        });
        this._appMixerScroll = new St.ScrollView({
            style_class: 'nomon-island-app-mixer-scroll',
            x_expand: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            enable_mouse_scrolling: true,
        });
        this._appMixerListBox = new St.BoxLayout({
            style_class: 'nomon-island-app-mixer-list',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._appMixerScroll.set_child(this._appMixerListBox);
        this._appMixerDrawer.add_child(this._appMixerScroll);
        this.actor.add_child(this._appMixerDrawer);

        // Brightness capsule slider + Night Light button on the right
        this._brightnessRow = new St.BoxLayout({
            style_class: 'nomon-island-quick-controls-row nomon-island-brightness-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._brightnessGroup = this._brightnessRow;

        this._brightnessCapsule = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style_class: 'nomon-island-capsule-slider-wrap',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._brightnessSlider = new Slider(0);
        this._brightnessSlider.x_expand = true;
        this._brightnessSlider.y_align = Clutter.ActorAlign.CENTER;
        this._brightnessSlider.accessible_name = 'Brightness';
        this._brightnessSlider.add_style_class_name('nomon-island-slider');
        this._brightnessSlider.add_style_class_name('nomon-island-capsule-slider');
        this._tracker.connect(this._brightnessSlider, 'notify::value', () => {
            if (this._syncingBrightness)
                return;
            onBrightnessChange?.(this._brightnessSlider.value);
        });
        this._brightnessCapsule.add_child(this._brightnessSlider);

        this._brightnessIcon = new St.Icon({
            style_class: 'nomon-island-quick-icon nomon-island-quick-brightness-icon',
            icon_name: DEFAULT_BRIGHTNESS_ICON,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._brightnessIconBin = new St.Bin({
            style_class: 'nomon-island-capsule-icon-bin',
            child: this._brightnessIcon,
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: false,
        });
        this._brightnessCapsule.add_child(this._brightnessIconBin);
        this._brightnessRow.add_child(this._brightnessCapsule);

        this._nightLightIcon = new St.Icon({
            style_class: 'nomon-island-quick-icon nomon-island-night-light-icon',
            icon_name: NIGHT_LIGHT_ICON,
        });
        this._nightLightBtn = new St.Button({
            style_class: 'nomon-island-ctrl-btn nomon-island-quick-side-btn nomon-island-night-light-btn',
            accessible_name: 'Turn Night Light on',
            child: this._nightLightIcon,
            reactive: false,
            can_focus: false,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._nightLightBtn, 'clicked', () => onToggleNightLight?.());
        this._brightnessRow.add_child(this._nightLightBtn);
        this.actor.add_child(this._brightnessRow);

        // Header-mounted Bluetooth drawer toggle (inside ExpandedView's header capsule)
        this._bluetoothToggleIcon = new St.Icon({
            style_class: 'nomon-island-header-cap-icon nomon-island-bluetooth-toggle-icon',
            icon_name: DEFAULT_BLUETOOTH_ICON,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._bluetoothToggleBtn = new St.Button({
            style_class: 'nomon-island-header-cap-btn nomon-island-bluetooth-toggle-btn',
            accessible_name: 'Show Bluetooth controls',
            child: this._bluetoothToggleIcon,
            reactive: false,
            can_focus: false,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._bluetoothToggleBtn, 'clicked', () => this._toggleBluetoothDrawer());

        // Header-mounted Wi-Fi drawer toggle (inside ExpandedView's header capsule)
        this._wifiToggleIcon = new St.Icon({
            style_class: 'nomon-island-header-cap-icon nomon-island-wifi-toggle-icon',
            icon_name: WIFI_OFFLINE_ICON,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._wifiToggleBtn = new St.Button({
            style_class: 'nomon-island-header-cap-btn nomon-island-wifi-toggle-btn',
            accessible_name: 'Show Wi-Fi controls',
            child: this._wifiToggleIcon,
            reactive: false,
            can_focus: false,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._wifiToggleBtn, 'clicked', () => this._toggleWifiDrawer());

        // Header-mounted Power Profile drawer toggle (inside ExpandedView's header capsule)
        this._powerProfileToggleIcon = new St.Icon({
            style_class: 'nomon-island-header-cap-icon nomon-island-power-profile-toggle-icon',
            icon_name: DEFAULT_POWER_PROFILE_ICON,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._powerProfileToggleBtn = new St.Button({
            style_class: 'nomon-island-header-cap-btn nomon-island-power-profile-toggle-btn',
            accessible_name: 'Show power profiles',
            child: this._powerProfileToggleIcon,
            reactive: false,
            can_focus: false,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._powerProfileToggleBtn, 'clicked', () => this._togglePowerProfileDrawer());

        // Collapsible inline Bluetooth power + paired-device drawer
        this._bluetoothDrawer = new St.BoxLayout({
            style_class: 'nomon-island-audio-drawer nomon-island-bluetooth-drawer',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            visible: false,
        });
        this.actor.add_child(this._bluetoothDrawer);

        // Collapsible inline Wi-Fi power + visible networks drawer
        this._wifiDrawer = new St.BoxLayout({
            style_class: 'nomon-island-audio-drawer nomon-island-wifi-drawer',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            visible: false,
        });
        this.actor.add_child(this._wifiDrawer);

        // Collapsible inline Power Profile selector drawer
        this._powerProfileDrawer = new St.BoxLayout({
            style_class: 'nomon-island-audio-drawer nomon-island-power-profile-drawer',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            visible: false,
        });
        this.actor.add_child(this._powerProfileDrawer);

        this._syncLayout();
    }

    getHeaderActionButtons() {
        return [
            this._bluetoothToggleBtn,
            this._wifiToggleBtn,
            this._powerProfileToggleBtn,
        ];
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

        if (!this._bluetoothDrawerExpanded) {
            if (this._outputDrawerExpanded)
                this.collapseOutputDrawer({notify: false});
            if (this._inputDrawerExpanded)
                this.collapseInputDrawer({notify: false});
            if (this._appMixerDrawerExpanded)
                this.collapseAppMixerDrawer({notify: false});
            if (this._wifiDrawerExpanded)
                this.collapseWifiDrawer({notify: false});
            if (this._powerProfileDrawerExpanded)
                this.collapsePowerProfileDrawer({notify: false});
        }

        this._bluetoothDrawerExpanded = !this._bluetoothDrawerExpanded;
        this._bluetoothDrawer.visible = this._bluetoothDrawerExpanded;
        if (this._bluetoothDrawerExpanded)
            this._bluetoothToggleBtn.add_style_class_name('nomon-island-bluetooth-toggle-btn-active');
        else
            this._bluetoothToggleBtn.remove_style_class_name('nomon-island-bluetooth-toggle-btn-active');

        this._syncBluetoothToggleAccessibleName();
        this._syncLayout();
        this._onBluetoothDrawerChanged?.(this._bluetoothDrawerExpanded);
    }

    _cancelBluetoothErrorTimer() {
        if (this._btErrorTimerId) {
            this._tracker.removeSource(this._btErrorTimerId);
            this._btErrorTimerId = 0;
        }
    }

    _clearBluetoothError({rebuild = false, notify = false} = {}) {
        this._cancelBluetoothErrorTimer();
        if (!this._btErrorMessage)
            return false;
        this._btErrorMessage = '';
        this._lastBtKey = '';
        if (rebuild && !this._destroyed && isActorAlive(this._bluetoothDrawer)) {
            this._rebuildBluetoothDrawer();
            if (notify && this._bluetoothDrawerExpanded)
                this._onBluetoothDrawerChanged?.(true);
        }
        return true;
    }

    _scheduleBluetoothErrorClear() {
        this._cancelBluetoothErrorTimer();
        this._btErrorTimerId = this._tracker.timeout(5000, () => {
            this._btErrorTimerId = 0;
            this._clearBluetoothError({rebuild: true, notify: true});
            return false;
        });
    }

    collapseBluetoothDrawer({notify = false} = {}) {
        this._clearBluetoothError({rebuild: false, notify: false});
        if (!this._bluetoothDrawerExpanded)
            return false;

        this._bluetoothDrawerExpanded = false;
        if (!this._destroyed && isActorAlive(this._bluetoothDrawer))
            this._bluetoothDrawer.visible = false;
        if (!this._destroyed && isActorAlive(this._bluetoothToggleBtn)) {
            this._bluetoothToggleBtn.remove_style_class_name('nomon-island-bluetooth-toggle-btn-active');
            this._syncBluetoothToggleAccessibleName();
        }
        this._syncLayout();
        if (notify)
            this._onBluetoothDrawerChanged?.(false);
        return true;
    }

    _disposeWifiDrawerItems() {
        if (this._wifiDrawerItemsScope) {
            this._wifiDrawerItemsScope.dispose();
            this._wifiDrawerItemsScope = null;
        }
        if (isActorAlive(this._wifiDrawer))
            this._wifiDrawer.destroy_all_children();
    }

    _syncWifiToggleAccessibleName() {
        if (!isActorAlive(this._wifiToggleBtn))
            return;
        this._wifiToggleBtn.accessible_name = buildWifiToggleAccessibleName({
            enabled: this._wifiControlState.enabled,
            expanded: this._wifiDrawerExpanded,
            connected: this._wifiControlState.connected,
            activeSsid: this._wifiControlState.activeSsid,
            strength: this._wifiControlState.strength,
        });
    }

    openWifiDrawer({notify = true} = {}) {
        if (this._destroyed || !isActorAlive(this.actor))
            return false;
        if (!this._wifiControlState.available)
            return false;
        if (this._wifiDrawerExpanded) {
            if (this._wifiControlState.enabled)
                this._onRefreshWifi?.();
            return false;
        }

        if (this._outputDrawerExpanded)
            this.collapseOutputDrawer({notify: false});
        if (this._inputDrawerExpanded)
            this.collapseInputDrawer({notify: false});
        if (this._appMixerDrawerExpanded)
            this.collapseAppMixerDrawer({notify: false});
        if (this._bluetoothDrawerExpanded)
            this.collapseBluetoothDrawer({notify: false});
        if (this._powerProfileDrawerExpanded)
            this.collapsePowerProfileDrawer({notify: false});

        if (this._wifiDrawerDirty)
            this._syncWifiDrawerContent();

        this._wifiDrawerExpanded = true;
        this._wifiDrawer.visible = true;
        this._wifiToggleBtn.add_style_class_name('nomon-island-wifi-toggle-btn-active');
        this._syncWifiToggleAccessibleName();
        this._syncLayout();

        if (this._wifiControlState.enabled)
            this._onRefreshWifi?.();
        if (notify)
            this._onWifiDrawerChanged?.(true);
        return true;
    }

    _toggleWifiDrawer() {
        if (this._destroyed || !isActorAlive(this.actor))
            return;
        if (!this._wifiControlState.available)
            return;

        if (!this._wifiDrawerExpanded) {
            this.openWifiDrawer({notify: true});
            return;
        }
        this.collapseWifiDrawer({notify: true});
    }

    collapseWifiDrawer({notify = false} = {}) {
        if (!this._wifiDrawerExpanded)
            return false;

        this._wifiDrawerExpanded = false;
        if (!this._destroyed && isActorAlive(this._wifiDrawer))
            this._wifiDrawer.visible = false;
        if (!this._destroyed && isActorAlive(this._wifiToggleBtn)) {
            this._wifiToggleBtn.remove_style_class_name('nomon-island-wifi-toggle-btn-active');
            this._syncWifiToggleAccessibleName();
        }
        this._syncLayout();
        if (notify)
            this._onWifiDrawerChanged?.(false);
        return true;
    }

    _rebuildWifiDrawer() {
        if (this._destroyed || !isActorAlive(this._wifiDrawer))
            return;

        this._disposeWifiDrawerItems();
        if (!this._wifiControlState.available)
            return;

        this._wifiDrawerItemsScope = this._tracker.createScope();
        const enabled = Boolean(this._wifiControlState.enabled);
        const powerPending = Boolean(this._wifiControlState.powerPending);
        const scanning = Boolean(this._wifiControlState.scanning);

        const headerRow = new St.BoxLayout({
            style_class: 'nomon-island-wifi-drawer-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        headerRow.add_child(new St.Label({
            style_class: 'nomon-island-wifi-drawer-title',
            text: 'Wi-Fi',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));

        const refreshIcon = new St.Icon({
            style_class: 'nomon-island-wifi-refresh-icon',
            icon_name: 'view-refresh-symbolic',
        });
        const refreshBtn = new St.Button({
            style_class: 'nomon-island-ctrl-btn nomon-island-wifi-refresh-btn',
            accessible_name: scanning ? 'Scanning for Wi-Fi networks' : 'Refresh Wi-Fi networks',
            child: refreshIcon,
            reactive: enabled && !scanning && !powerPending,
            can_focus: enabled && !scanning && !powerPending,
            visible: enabled,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._wifiDrawerItemsScope.connect(refreshBtn, 'clicked', () => {
            if (this._wifiControlState.enabled && !this._wifiControlState.scanning)
                this._onRefreshWifi?.();
        });
        headerRow.add_child(refreshBtn);

        const powerBtn = new St.Button({
            style_class: enabled
                ? 'nomon-island-wifi-power-btn nomon-island-wifi-power-btn-active'
                : 'nomon-island-wifi-power-btn',
            label: powerPending ? '…' : (enabled ? 'On' : 'Off'),
            accessible_name: powerPending
                ? 'Wi-Fi power change pending'
                : (enabled ? 'Turn Wi-Fi off' : 'Turn Wi-Fi on'),
            reactive: !powerPending,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._wifiDrawerItemsScope.connect(powerBtn, 'clicked', () => {
            if (!this._wifiControlState.powerPending)
                this._onToggleWifiPower?.(!this._wifiControlState.enabled);
        });
        headerRow.add_child(powerBtn);
        this._wifiDrawer.add_child(headerRow);

        if (!enabled) {
            this._wifiDrawer.add_child(new St.Label({
                style_class: 'nomon-island-wifi-empty-label',
                text: 'Wi-Fi is off',
                x_expand: true,
            }));
            return;
        }

        if (this._wifiNetworks.length === 0) {
            this._wifiDrawer.add_child(new St.Label({
                style_class: 'nomon-island-wifi-empty-label',
                text: scanning ? 'Scanning for networks…' : 'No Wi-Fi networks found',
                x_expand: true,
            }));
            return;
        }

        const visibleNetworks = this._wifiNetworks.slice(0, 8);
        for (const network of visibleNetworks) {
            const rowContent = new St.BoxLayout({
                style_class: 'nomon-island-audio-device-row',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            rowContent.add_child(new St.Icon({
                style_class: 'nomon-island-audio-device-icon',
                icon_name: network.iconName,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const nameLabel = new St.Label({
                style_class: 'nomon-island-audio-device-label',
                text: network.ssid,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            rowContent.add_child(nameLabel);

            if (network.protected && !network.active) {
                rowContent.add_child(new St.Icon({
                    style_class: 'nomon-island-wifi-lock-icon',
                    icon_name: 'network-wireless-encrypted-symbolic',
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }

            if (network.pending) {
                rowContent.add_child(new St.Label({
                    style_class: 'nomon-island-wifi-pending-label',
                    text: '…',
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            } else if (network.active) {
                rowContent.add_child(new St.Icon({
                    style_class: 'nomon-island-audio-device-check',
                    icon_name: 'object-select-symbolic',
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }

            const btn = new St.Button({
                style_class: network.active
                    ? 'nomon-island-audio-device-btn nomon-island-audio-device-btn-active'
                    : 'nomon-island-audio-device-btn',
                accessible_name: network.accessibleName,
                child: rowContent,
                reactive: !network.pending && enabled,
                can_focus: true,
                x_expand: true,
            });
            this._wifiDrawerItemsScope.connect(btn, 'clicked', () => {
                if (network.pending || !this._wifiControlState.enabled)
                    return;
                if (network.active) {
                    this._onDisconnectWifi?.();
                } else if (network.saved && network.savedConnectionPath) {
                    this._onSelectWifiNetwork?.(network.savedConnectionPath, network.path);
                } else {
                    this._onOpenWifiSettings?.();
                }
            });
            this._wifiDrawer.add_child(btn);
        }
    }

    _syncWifiDrawerContent() {
        const controlState = this._wifiControlState;
        const available = Boolean(controlState.available);
        const enabled = Boolean(available && controlState.enabled);
        const powerPending = Boolean(controlState.powerPending);
        const scanning = Boolean(controlState.scanning);

        const networks = enabled
            ? prepareWifiNetworks(controlState.accessPoints, {
                activeApPath: controlState.activeApPath,
                activeSsid: controlState.activeSsid,
                savedConnections: controlState.savedConnections,
                pendingApPath: controlState.pendingApPath,
                pendingConnectionPath: controlState.pendingConnectionPath,
            })
            : [];

        const prevRowCount = Math.min(8, this._wifiNetworks.length);
        const nextRowCount = Math.min(8, networks.length);
        this._wifiNetworks = networks;
        this._wifiDrawerDirty = false;

        const wifiKey = `${available ? 1 : 0}|${enabled ? 1 : 0}|${powerPending ? 1 : 0}|${scanning ? 1 : 0}|` +
            networks.slice(0, 8).map(n =>
                `${n.path}:${n.ssid}:${n.strength}:${n.active ? 1 : 0}:${n.saved ? 1 : 0}:${n.protected ? 1 : 0}:${n.pending ? 1 : 0}`
            ).join(';');
        if (wifiKey !== this._lastWifiKey) {
            this._lastWifiKey = wifiKey;
            this._rebuildWifiDrawer();
            return prevRowCount !== nextRowCount;
        }
        return false;
    }

    updateWifi(controlState = {}) {
        if (this._destroyed || !isActorAlive(this.actor))
            return false;

        const available = Boolean(controlState?.available);
        const hardwareEnabled = controlState?.hardwareEnabled !== false;
        const enabled = Boolean(available && controlState?.enabled);
        const connected = Boolean(enabled && controlState?.connected);
        const powerPending = Boolean(controlState?.powerPending);
        const scanning = Boolean(controlState?.scanning);
        const activeApPath = typeof controlState?.activeApPath === 'string' ? controlState.activeApPath : '';
        const activeSsid = typeof controlState?.activeSsid === 'string' ? controlState.activeSsid : '';
        const strength = Number(controlState?.strength) || 0;
        const pendingApPath = typeof controlState?.pendingApPath === 'string' ? controlState.pendingApPath : '';
        const pendingConnectionPath = typeof controlState?.pendingConnectionPath === 'string'
            ? controlState.pendingConnectionPath
            : '';
        const disconnectPending = Boolean(controlState?.disconnectPending);

        this._wifiControlState = {
            available,
            hardwareEnabled,
            enabled,
            connected,
            powerPending,
            scanning,
            activeApPath,
            activeSsid,
            strength,
            iconName: controlState?.iconName || resolveWifiStatusIcon({
                available,
                enabled,
                connected,
                strength,
            }),
            accessPoints: Array.isArray(controlState?.accessPoints) ? controlState.accessPoints : [],
            savedConnections: Array.isArray(controlState?.savedConnections) ? controlState.savedConnections : [],
            pendingApPath,
            pendingConnectionPath,
            disconnectPending,
        };

        this._wifiToggleBtn.visible = available;
        this._wifiToggleBtn.reactive = available;
        this._wifiToggleBtn.can_focus = available;
        this._wifiToggleIcon.icon_name = this._wifiControlState.iconName;
        this._syncWifiToggleAccessibleName();

        let layoutChanged = false;
        if (!available) {
            if (this._wifiDrawerExpanded)
                layoutChanged = this.collapseWifiDrawer({notify: false});
            this._wifiNetworks = [];
            this._wifiDrawerDirty = false;
            this._lastWifiKey = '';
            this._disposeWifiDrawerItems();
            if (this._syncLayout())
                layoutChanged = true;
            return layoutChanged;
        }

        if (!this._wifiDrawerExpanded) {
            this._wifiDrawerDirty = true;
            if (this._syncLayout())
                layoutChanged = true;
            return layoutChanged;
        }

        if (this._syncWifiDrawerContent())
            layoutChanged = true;

        if (this._syncLayout())
            layoutChanged = true;
        return layoutChanged;
    }

    _disposePowerProfileDrawerItems() {
        if (this._powerProfileDrawerItemsScope) {
            this._powerProfileDrawerItemsScope.dispose();
            this._powerProfileDrawerItemsScope = null;
        }
        if (isActorAlive(this._powerProfileDrawer))
            this._powerProfileDrawer.destroy_all_children();
    }

    _syncPowerProfileToggleAccessibleName() {
        if (!isActorAlive(this._powerProfileToggleBtn))
            return;
        this._powerProfileToggleBtn.accessible_name = buildPowerProfileToggleAccessibleName({
            activeProfile: this._powerProfileState.activeProfile,
            expanded: this._powerProfileDrawerExpanded,
            degradedReason: this._powerProfileState.performanceDegraded,
        });
    }

    _togglePowerProfileDrawer() {
        if (this._destroyed || !isActorAlive(this.actor))
            return;
        if (!this._powerProfileState.available || this._powerProfiles.length === 0)
            return;

        if (!this._powerProfileDrawerExpanded) {
            if (this._outputDrawerExpanded)
                this.collapseOutputDrawer({notify: false});
            if (this._inputDrawerExpanded)
                this.collapseInputDrawer({notify: false});
            if (this._appMixerDrawerExpanded)
                this.collapseAppMixerDrawer({notify: false});
            if (this._bluetoothDrawerExpanded)
                this.collapseBluetoothDrawer({notify: false});
            if (this._wifiDrawerExpanded)
                this.collapseWifiDrawer({notify: false});
        }

        this._powerProfileDrawerExpanded = !this._powerProfileDrawerExpanded;
        this._powerProfileDrawer.visible = this._powerProfileDrawerExpanded;
        if (this._powerProfileDrawerExpanded)
            this._powerProfileToggleBtn.add_style_class_name('nomon-island-power-profile-toggle-btn-active');
        else
            this._powerProfileToggleBtn.remove_style_class_name('nomon-island-power-profile-toggle-btn-active');

        this._syncPowerProfileToggleAccessibleName();
        this._syncLayout();
        this._onPowerProfileDrawerChanged?.(this._powerProfileDrawerExpanded);
    }

    collapsePowerProfileDrawer({notify = false} = {}) {
        if (!this._powerProfileDrawerExpanded)
            return false;

        this._powerProfileDrawerExpanded = false;
        if (!this._destroyed && isActorAlive(this._powerProfileDrawer))
            this._powerProfileDrawer.visible = false;
        if (!this._destroyed && isActorAlive(this._powerProfileToggleBtn)) {
            this._powerProfileToggleBtn.remove_style_class_name('nomon-island-power-profile-toggle-btn-active');
            this._syncPowerProfileToggleAccessibleName();
        }
        this._syncLayout();
        if (notify)
            this._onPowerProfileDrawerChanged?.(false);
        return true;
    }

    _rebuildPowerProfileDrawer() {
        if (this._destroyed || !isActorAlive(this._powerProfileDrawer))
            return;

        this._disposePowerProfileDrawerItems();
        if (!this._powerProfileState.available || this._powerProfiles.length === 0)
            return;

        this._powerProfileDrawerItemsScope = this._tracker.createScope();
        const hasPending = Boolean(this._powerProfileState.pendingProfile);

        for (const profile of this._powerProfiles) {
            const rowContent = new St.BoxLayout({
                style_class: 'nomon-island-audio-device-row',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            rowContent.add_child(new St.Icon({
                style_class: 'nomon-island-audio-device-icon',
                icon_name: profile.iconName,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const nameLabel = new St.Label({
                style_class: 'nomon-island-audio-device-label',
                text: profile.label,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            rowContent.add_child(nameLabel);

            if (profile.pending) {
                rowContent.add_child(new St.Label({
                    style_class: 'nomon-island-power-profile-pending-label',
                    text: '…',
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            } else if (profile.active) {
                rowContent.add_child(new St.Icon({
                    style_class: 'nomon-island-audio-device-check',
                    icon_name: 'object-select-symbolic',
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }

            const btn = new St.Button({
                style_class: profile.active
                    ? 'nomon-island-audio-device-btn nomon-island-audio-device-btn-active'
                    : 'nomon-island-audio-device-btn',
                accessible_name: profile.accessibleName,
                child: rowContent,
                reactive: !hasPending,
                can_focus: true,
                x_expand: true,
            });
            this._powerProfileDrawerItemsScope.connect(btn, 'clicked', () => {
                if (this._powerProfileState.pendingProfile)
                    return;
                if (!profile.active)
                    this._onSelectPowerProfile?.(profile.id);
                this.collapsePowerProfileDrawer({notify: true});
            });
            this._powerProfileDrawer.add_child(btn);
        }

        const degradedText = formatPerformanceDegradedReason(
            this._powerProfileState.performanceDegraded
        );
        if (degradedText) {
            this._powerProfileDrawer.add_child(new St.Label({
                style_class: 'nomon-island-power-profile-degraded-label',
                text: degradedText,
                x_expand: true,
            }));
        }
    }

    updatePowerProfile(state = {}) {
        if (this._destroyed || !isActorAlive(this.actor))
            return false;

        const activeProfile = typeof state?.activeProfile === 'string' ? state.activeProfile : '';
        const pendingProfile = typeof state?.pendingProfile === 'string' ? state.pendingProfile : '';
        const performanceDegraded = typeof state?.performanceDegraded === 'string'
            ? state.performanceDegraded
            : '';
        const prepared = preparePowerProfiles(state?.profiles ?? [], {
            activeProfile,
            pendingProfile,
        });
        const available = Boolean(state?.available) && prepared.length > 0;

        const prevRowCount = this._powerProfiles.length +
            (formatPerformanceDegradedReason(this._powerProfileState.performanceDegraded) ? 1 : 0);
        const nextRowCount = prepared.length +
            (formatPerformanceDegradedReason(performanceDegraded) ? 1 : 0);

        this._powerProfileState = {
            available,
            activeProfile,
            profiles: prepared.map(p => p.id),
            performanceDegraded,
            pendingProfile,
        };
        this._powerProfiles = prepared;

        this._powerProfileToggleBtn.visible = available;
        this._powerProfileToggleBtn.reactive = available;
        this._powerProfileToggleBtn.can_focus = available;
        this._powerProfileToggleIcon.icon_name = resolvePowerProfileIcon(activeProfile);
        this._syncPowerProfileToggleAccessibleName();

        let layoutChanged = false;
        if (!available && this._powerProfileDrawerExpanded)
            layoutChanged = this.collapsePowerProfileDrawer({notify: false});

        const key = `${available ? 1 : 0}|${activeProfile}|${pendingProfile}|${performanceDegraded}|` +
            prepared.map(p => `${p.id}:${p.active ? 1 : 0}:${p.pending ? 1 : 0}`).join(';');
        if (key !== this._lastPowerProfileKey) {
            this._lastPowerProfileKey = key;
            this._rebuildPowerProfileDrawer();
            if (this._powerProfileDrawerExpanded && prevRowCount !== nextRowCount)
                layoutChanged = true;
        }

        if (this._syncLayout())
            layoutChanged = true;
        return layoutChanged;
    }

    collapseDrawers({notify = false} = {}) {
        const audioCollapsed = this.collapseOutputDrawer({notify: false});
        const inputCollapsed = this.collapseInputDrawer({notify: false});
        const appMixerCollapsed = this.collapseAppMixerDrawer({notify: false});
        const btCollapsed = this.collapseBluetoothDrawer({notify: false});
        const wifiCollapsed = this.collapseWifiDrawer({notify: false});
        const powerCollapsed = this.collapsePowerProfileDrawer({notify: false});
        const changed = audioCollapsed || inputCollapsed || appMixerCollapsed || btCollapsed || wifiCollapsed || powerCollapsed;
        if (changed && notify) {
            this._onOutputDrawerChanged?.(false);
            this._onInputDrawerChanged?.(false);
            this._onAppMixerDrawerChanged?.(false);
            this._onBluetoothDrawerChanged?.(false);
            this._onWifiDrawerChanged?.(false);
            this._onPowerProfileDrawerChanged?.(false);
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

        if (this._btErrorMessage) {
            const errorLabel = new St.Label({
                style_class: 'nomon-island-bluetooth-error-bar',
                text: this._btErrorMessage,
                accessible_name: `Bluetooth error: ${this._btErrorMessage}`,
                x_expand: true,
            });
            errorLabel.clutter_text.line_wrap = true;
            this._bluetoothDrawer.add_child(errorLabel);
        }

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
        const rawError = controlState?.lastError;
        const incomingErrorMsg = typeof rawError?.message === 'string' ? rawError.message.trim() : '';
        const incomingErrorTs = Number.isFinite(rawError?.timestamp) ? rawError.timestamp : 0;

        const prevRowCount = this._btPairedDevices.length;
        const prevHasError = Boolean(this._btErrorMessage);
        if (incomingErrorMsg) {
            const isNewError = incomingErrorMsg !== this._btErrorMessage ||
                (incomingErrorTs > 0 && incomingErrorTs !== this._btErrorTimestamp);
            if (isNewError) {
                this._btErrorMessage = incomingErrorMsg;
                this._btErrorTimestamp = incomingErrorTs;
                this._scheduleBluetoothErrorClear();
            }
        } else if (rawError === null && this._btErrorMessage) {
            this._cancelBluetoothErrorTimer();
            this._btErrorMessage = '';
        }
        const nextHasError = Boolean(this._btErrorMessage);

        this._btControlState = {
            hasAdapter,
            powered,
            adapterPending,
            devices: Array.isArray(controlState?.devices) ? controlState.devices : [],
            lastError: incomingErrorMsg
                ? {message: incomingErrorMsg, devicePath: rawError?.devicePath || '', timestamp: incomingErrorTs}
                : null,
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

        const btKey = `${hasAdapter ? 1 : 0}|${powered ? 1 : 0}|${adapterPending ? 1 : 0}|${this._btErrorMessage}|` +
            pairedDevices.map(d => `${d.path}:${d.name}:${d.iconName}:${d.connected ? 1 : 0}:${d.pending ? 1 : 0}`).join(';');
        if (btKey !== this._lastBtKey) {
            this._lastBtKey = btKey;
            this._rebuildBluetoothDrawer();
            if (this._bluetoothDrawerExpanded && (prevRowCount !== pairedDevices.length || prevHasError !== nextHasError))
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

        if (!this._outputDrawerExpanded) {
            if (this._inputDrawerExpanded)
                this.collapseInputDrawer({notify: false});
            if (this._appMixerDrawerExpanded)
                this.collapseAppMixerDrawer({notify: false});
            if (this._bluetoothDrawerExpanded)
                this.collapseBluetoothDrawer({notify: false});
            if (this._wifiDrawerExpanded)
                this.collapseWifiDrawer({notify: false});
            if (this._powerProfileDrawerExpanded)
                this.collapsePowerProfileDrawer({notify: false});
        }

        this._outputDrawerExpanded = !this._outputDrawerExpanded;
        this._outputDrawer.visible = this._outputDrawerExpanded;
        this._outputToggleIcon.icon_name = this._outputDrawerExpanded
            ? 'pan-up-symbolic'
            : 'pan-down-symbolic';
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
        if (!this._destroyed && isActorAlive(this._outputToggleIcon))
            this._outputToggleIcon.icon_name = 'pan-down-symbolic';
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

    _disposeInputDrawerItems() {
        if (this._inputDrawerItemsScope) {
            this._inputDrawerItemsScope.dispose();
            this._inputDrawerItemsScope = null;
        }
        if (isActorAlive(this._inputDrawer))
            this._inputDrawer.destroy_all_children();
    }

    _syncInputToggleAccessibleName() {
        if (isActorAlive(this._micMuteBtn)) {
            this._micMuteBtn.accessible_name = buildMicMuteAccessibleName({
                available: this._micAvailable,
                muted: this._micMuted,
                activeInputName: this._activeInputName,
            });
        }
        if (isActorAlive(this._inputToggleBtn)) {
            this._inputToggleBtn.accessible_name = buildInputToggleAccessibleName({
                expanded: this._inputDrawerExpanded,
                activeInputName: this._activeInputName,
            });
        }
    }

    _toggleInputDrawer() {
        if (this._destroyed || !isActorAlive(this.actor))
            return;
        if (!this._volumeEnabled || !this._micAvailable || this._inputs.length < 2)
            return;

        if (!this._inputDrawerExpanded) {
            if (this._outputDrawerExpanded)
                this.collapseOutputDrawer({notify: false});
            if (this._appMixerDrawerExpanded)
                this.collapseAppMixerDrawer({notify: false});
            if (this._bluetoothDrawerExpanded)
                this.collapseBluetoothDrawer({notify: false});
            if (this._wifiDrawerExpanded)
                this.collapseWifiDrawer({notify: false});
            if (this._powerProfileDrawerExpanded)
                this.collapsePowerProfileDrawer({notify: false});
        }

        this._inputDrawerExpanded = !this._inputDrawerExpanded;
        this._inputDrawer.visible = this._inputDrawerExpanded;
        if (isActorAlive(this._inputToggleIcon)) {
            this._inputToggleIcon.icon_name = this._inputDrawerExpanded
                ? 'pan-up-symbolic'
                : 'pan-down-symbolic';
        }
        if (this._inputDrawerExpanded)
            this._inputToggleBtn.add_style_class_name('nomon-island-input-toggle-btn-active');
        else
            this._inputToggleBtn.remove_style_class_name('nomon-island-input-toggle-btn-active');

        this._syncInputToggleAccessibleName();
        this._onInputDrawerChanged?.(this._inputDrawerExpanded);
    }

    collapseInputDrawer({notify = false} = {}) {
        if (!this._inputDrawerExpanded)
            return false;

        this._inputDrawerExpanded = false;
        if (!this._destroyed && isActorAlive(this._inputDrawer))
            this._inputDrawer.visible = false;
        if (!this._destroyed && isActorAlive(this._inputToggleIcon))
            this._inputToggleIcon.icon_name = 'pan-down-symbolic';
        if (!this._destroyed && isActorAlive(this._inputToggleBtn)) {
            this._inputToggleBtn.remove_style_class_name('nomon-island-input-toggle-btn-active');
            this._syncInputToggleAccessibleName();
        }
        if (notify)
            this._onInputDrawerChanged?.(false);
        return true;
    }

    _rebuildInputDrawer() {
        if (this._destroyed || !isActorAlive(this._inputDrawer))
            return;

        this._disposeInputDrawerItems();
        if (this._inputs.length < 2)
            return;

        this._inputDrawerItemsScope = this._tracker.createScope();
        for (const device of this._inputs) {
            const isActive = Boolean(device.active);
            const rowContent = new St.BoxLayout({
                style_class: 'nomon-island-audio-device-row',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            rowContent.add_child(new St.Icon({
                style_class: 'nomon-island-audio-device-icon',
                icon_name: device.iconName || DEFAULT_INPUT_ICON,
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
                    ? `${device.name} (active audio input)`
                    : `Switch audio input to ${device.name}`,
                child: rowContent,
                reactive: true,
                can_focus: true,
                x_expand: true,
            });
            this._inputDrawerItemsScope.connect(btn, 'clicked', () => {
                this._onSelectInput?.(device.id);
                this.collapseInputDrawer({notify: true});
            });
            this._inputDrawer.add_child(btn);
        }
    }

    _disposeAppMixerDrawerItems() {
        if (this._appMixerDrawerItemsScope) {
            this._appMixerDrawerItemsScope.dispose();
            this._appMixerDrawerItemsScope = null;
        }
        this._appStreamRows.clear();
        this._syncingAppStreamIds.clear();
        if (isActorAlive(this._appMixerListBox))
            this._appMixerListBox.destroy_all_children();
    }

    _syncAppMixerToggleAccessibleName() {
        if (!isActorAlive(this._appMixerToggleBtn))
            return;
        this._appMixerToggleBtn.accessible_name = buildAppMixerToggleAccessibleName({
            expanded: this._appMixerDrawerExpanded,
            count: this._appStreams.length,
        });
    }

    _syncAppMixerToggleVisibility() {
        if (!isActorAlive(this._appMixerToggleBtn))
            return false;
        const shouldShow = Boolean(
            this._volumeAvailable &&
            this._showAppVolumeMixer &&
            this._appStreams.length >= 1
        );
        const changed = this._appMixerToggleBtn.visible !== shouldShow;
        this._appMixerToggleBtn.visible = shouldShow;
        this._appMixerToggleBtn.reactive = shouldShow;
        this._appMixerToggleBtn.can_focus = shouldShow;
        this._syncAppMixerToggleAccessibleName();
        return changed;
    }

    _toggleAppMixerDrawer() {
        if (this._destroyed || !isActorAlive(this.actor))
            return;
        if (!this._volumeEnabled || !this._volumeAvailable || !this._showAppVolumeMixer || this._appStreams.length === 0)
            return;

        if (!this._appMixerDrawerExpanded) {
            if (this._outputDrawerExpanded)
                this.collapseOutputDrawer({notify: false});
            if (this._inputDrawerExpanded)
                this.collapseInputDrawer({notify: false});
            if (this._bluetoothDrawerExpanded)
                this.collapseBluetoothDrawer({notify: false});
            if (this._wifiDrawerExpanded)
                this.collapseWifiDrawer({notify: false});
            if (this._powerProfileDrawerExpanded)
                this.collapsePowerProfileDrawer({notify: false});
        }

        this._appMixerDrawerExpanded = !this._appMixerDrawerExpanded;
        this._appMixerDrawer.visible = this._appMixerDrawerExpanded;
        if (this._appMixerDrawerExpanded)
            this._appMixerToggleBtn.add_style_class_name('nomon-island-app-mixer-toggle-btn-active');
        else
            this._appMixerToggleBtn.remove_style_class_name('nomon-island-app-mixer-toggle-btn-active');

        this._syncAppMixerToggleAccessibleName();
        this._onAppMixerDrawerChanged?.(this._appMixerDrawerExpanded);
    }

    collapseAppMixerDrawer({notify = false} = {}) {
        if (!this._appMixerDrawerExpanded)
            return false;

        this._appMixerDrawerExpanded = false;
        if (!this._destroyed && isActorAlive(this._appMixerDrawer))
            this._appMixerDrawer.visible = false;
        if (!this._destroyed && isActorAlive(this._appMixerToggleBtn)) {
            this._appMixerToggleBtn.remove_style_class_name('nomon-island-app-mixer-toggle-btn-active');
            this._syncAppMixerToggleAccessibleName();
        }
        if (notify)
            this._onAppMixerDrawerChanged?.(false);
        return true;
    }

    _rebuildAppMixerDrawer() {
        if (this._destroyed || !isActorAlive(this._appMixerDrawer) || !isActorAlive(this._appMixerListBox))
            return;

        this._disposeAppMixerDrawerItems();
        if (!this._showAppVolumeMixer || this._appStreams.length === 0)
            return;

        this._appMixerDrawerItemsScope = this._tracker.createScope();
        for (const stream of this._appStreams) {
            const row = new St.BoxLayout({
                style_class: 'nomon-island-app-mixer-row',
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
            });

            const header = new St.BoxLayout({
                style_class: 'nomon-island-app-mixer-row-header',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            header.add_child(new St.Icon({
                style_class: 'nomon-island-app-mixer-icon',
                icon_name: stream.iconName || DEFAULT_APP_STREAM_ICON,
                y_align: Clutter.ActorAlign.CENTER,
            }));

            const nameLabel = new St.Label({
                style_class: 'nomon-island-app-mixer-label',
                text: stream.displayName || stream.name,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            header.add_child(nameLabel);

            const pctLabel = new St.Label({
                style_class: stream.muted
                    ? 'nomon-island-app-mixer-pct nomon-island-app-mixer-pct-muted'
                    : 'nomon-island-app-mixer-pct',
                text: `${stream.percentage}%`,
                y_align: Clutter.ActorAlign.CENTER,
            });
            header.add_child(pctLabel);

            const muteIcon = new St.Icon({
                style_class: 'nomon-island-app-mixer-mute-icon',
                icon_name: stream.volumeIconName || APP_MUTED_ICON,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const muteBtn = new St.Button({
                style_class: stream.muted
                    ? 'nomon-island-ctrl-btn nomon-island-app-mixer-mute-btn nomon-island-app-mixer-mute-btn-muted'
                    : 'nomon-island-ctrl-btn nomon-island-app-mixer-mute-btn',
                accessible_name: stream.muteAccessibleName,
                child: muteIcon,
                reactive: true,
                can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            this._appMixerDrawerItemsScope.connect(muteBtn, 'clicked', () => {
                this._onToggleAppMute?.(stream.id);
            });
            header.add_child(muteBtn);
            row.add_child(header);

            const slider = new Slider(stream.level);
            slider.x_expand = true;
            slider.y_align = Clutter.ActorAlign.CENTER;
            slider.accessible_name = stream.sliderAccessibleName;
            slider.add_style_class_name('nomon-island-slider');
            slider.add_style_class_name('nomon-island-app-mixer-slider');
            this._appMixerDrawerItemsScope.connect(slider, 'notify::value', () => {
                if (this._syncingAppStreamIds.has(stream.id))
                    return;
                this._onSetAppVolume?.(stream.id, slider.value);
            });
            row.add_child(slider);

            this._appStreamRows.set(stream.id, {row, slider, muteBtn, muteIcon, pctLabel});
            this._appMixerListBox.add_child(row);
        }
    }

    _syncAppMixerRowsInPlace() {
        if (this._destroyed || !isActorAlive(this._appMixerDrawer))
            return;

        for (const stream of this._appStreams) {
            const refs = this._appStreamRows.get(stream.id);
            if (!refs)
                continue;
            const {slider, muteBtn, muteIcon, pctLabel} = refs;
            if (isActorAlive(slider)) {
                this._syncingAppStreamIds.add(stream.id);
                try {
                    slider.value = stream.level;
                } finally {
                    this._syncingAppStreamIds.delete(stream.id);
                }
                slider.accessible_name = stream.sliderAccessibleName;
            }
            if (isActorAlive(pctLabel)) {
                const nextPctText = `${stream.percentage}%`;
                if (pctLabel.text !== nextPctText)
                    pctLabel.text = nextPctText;
                if (stream.muted)
                    pctLabel.add_style_class_name('nomon-island-app-mixer-pct-muted');
                else
                    pctLabel.remove_style_class_name('nomon-island-app-mixer-pct-muted');
            }
            if (isActorAlive(muteIcon))
                muteIcon.icon_name = stream.volumeIconName || APP_MUTED_ICON;
            if (isActorAlive(muteBtn)) {
                muteBtn.accessible_name = stream.muteAccessibleName;
                if (stream.muted)
                    muteBtn.add_style_class_name('nomon-island-app-mixer-mute-btn-muted');
                else
                    muteBtn.remove_style_class_name('nomon-island-app-mixer-mute-btn-muted');
            }
        }
    }

    setAppVolumeMixerEnabled(enabled) {
        if (this._destroyed || !isActorAlive(this.actor))
            return false;

        const nextEnabled = Boolean(enabled);
        if (this._showAppVolumeMixer === nextEnabled)
            return false;

        this._showAppVolumeMixer = nextEnabled;
        let layoutChanged = this._syncAppMixerToggleVisibility();
        if (!nextEnabled) {
            if (this._appMixerDrawerExpanded)
                layoutChanged = this.collapseAppMixerDrawer({notify: false}) || layoutChanged;
            this._lastAppStreamsStructureKey = '';
            this._disposeAppMixerDrawerItems();
        } else if (this._appStreams.length > 0) {
            this._lastAppStreamsStructureKey = buildAppStreamStructureKey(this._appStreams);
            this._rebuildAppMixerDrawer();
        }

        if (this._syncLayout())
            layoutChanged = true;
        return layoutChanged;
    }

    _syncLayout() {
        if (this._destroyed || !isActorAlive(this.actor))
            return false;

        const layout = computeQuickControlsLayout({
            volumeEnabled: this._volumeEnabled,
            brightnessEnabled: this._brightnessEnabled,
            brightnessAvailable: this._brightnessAvailable,
        });

        const showMic = Boolean(layout.showVolume && this._micAvailable);
        const hasAudioRow = Boolean(layout.showVolume || showMic);
        const showNightLight = Boolean(this._nightLightAvailable);
        const hasDisplayRow = Boolean(layout.showBrightness);
        const anySystemDrawerOpen = Boolean(
            this._bluetoothDrawerExpanded ||
            this._wifiDrawerExpanded ||
            this._powerProfileDrawerExpanded
        );

        let drawerCollapsed = false;
        if (!layout.showVolume && this._outputDrawerExpanded)
            drawerCollapsed = this.collapseOutputDrawer({notify: false});
        if (!showMic && this._inputDrawerExpanded)
            drawerCollapsed = this.collapseInputDrawer({notify: false}) || drawerCollapsed;
        if ((!layout.showVolume || !this._showAppVolumeMixer || this._appStreams.length === 0) && this._appMixerDrawerExpanded)
            drawerCollapsed = this.collapseAppMixerDrawer({notify: false}) || drawerCollapsed;

        const visible = hasAudioRow || hasDisplayRow || anySystemDrawerOpen;
        const changed =
            this.actor.visible !== visible ||
            this._controlsRow.visible !== hasAudioRow ||
            this._volumeGroup.visible !== layout.showVolume ||
            this._micGroup.visible !== showMic ||
            this._brightnessRow.visible !== hasDisplayRow ||
            this._nightLightBtn.visible !== (hasDisplayRow && showNightLight) ||
            drawerCollapsed;

        this._controlsRow.visible = hasAudioRow;
        this._volumeGroup.visible = layout.showVolume;
        this._micGroup.visible = showMic;
        this._brightnessRow.visible = hasDisplayRow;
        this._nightLightBtn.visible = hasDisplayRow && showNightLight;
        this.actor.visible = visible;
        this._splitMode = false;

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
        micAvailable = false,
        micLevel = 0,
        micPercentage = 0,
        micMuted = true,
        micIconName = MIC_MUTED_ICON,
        activeInputId = null,
        activeInputName = '',
        activeInputIcon = DEFAULT_INPUT_ICON,
        inputs = [],
        appStreams = [],
    }) {
        if (this._destroyed || !isActorAlive(this.actor))
            return false;

        this._volumeAvailable = Boolean(available);
        this._muteBtn.reactive = available;
        this._slider.reactive = available;
        this._muteIcon.icon_name = iconName;
        this._muteBtn.accessible_name = !available
            ? 'Toggle mute'
            : iconName === 'audio-volume-muted-symbolic'
                ? 'Unmute audio'
                : 'Mute audio';
        this._slider.accessible_name = `Volume ${percentage}%`;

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

        this._outputToggleIcon.icon_name = this._outputDrawerExpanded
            ? 'pan-up-symbolic'
            : 'pan-down-symbolic';
        this._outputToggleBtn.visible = hasMultiple;
        this._outputToggleBtn.reactive = hasMultiple;
        this._outputToggleBtn.can_focus = hasMultiple;
        this._syncOutputToggleAccessibleName();

        let layoutChanged = false;
        if (!hasMultiple && this._outputDrawerExpanded)
            layoutChanged = this.collapseOutputDrawer({notify: false});

        if (nextOutputs !== this._lastOutputsRef) {
            const outputsKey = nextOutputs
                .map(d => `${d.id}:${d.name}:${d.iconName}:${d.active ? 1 : 0}`)
                .join('|');
            this._lastOutputsRef = nextOutputs;
            if (outputsKey !== this._lastOutputsKey) {
                this._lastOutputsKey = outputsKey;
                this._rebuildOutputDrawer();
                if (this._outputDrawerExpanded && prevOutputCount !== nextOutputs.length)
                    layoutChanged = true;
            }
        }

        // Synchronize microphone mute button & input device switcher drawer
        const isMicAvailable = Boolean(micAvailable);
        const isMicMuted = Boolean(micMuted);
        this._micAvailable = isMicAvailable;
        this._micMuted = isMicMuted;

        this._micMuteBtn.reactive = isMicAvailable;
        this._micMuteBtn.can_focus = isMicAvailable;
        this._micMuteIcon.icon_name = micIconName || MIC_MUTED_ICON;
        if (isMicMuted)
            this._micMuteBtn.add_style_class_name('nomon-island-mic-mute-btn-muted');
        else
            this._micMuteBtn.remove_style_class_name('nomon-island-mic-mute-btn-muted');

        const prevInputCount = this._inputs.length;
        const nextInputs = Array.isArray(inputs) ? inputs : [];
        const hasMultipleInputs = isMicAvailable && nextInputs.length >= 2;
        this._inputs = nextInputs;
        this._activeInputId = activeInputId;
        this._activeInputName = activeInputName || '';
        this._activeInputIcon = activeInputIcon || DEFAULT_INPUT_ICON;

        this._inputToggleIcon.icon_name = this._inputDrawerExpanded
            ? 'pan-up-symbolic'
            : 'pan-down-symbolic';
        this._inputToggleBtn.visible = hasMultipleInputs;
        this._inputToggleBtn.reactive = hasMultipleInputs;
        this._inputToggleBtn.can_focus = hasMultipleInputs;
        this._syncInputToggleAccessibleName();

        if (!hasMultipleInputs && this._inputDrawerExpanded)
            layoutChanged = this.collapseInputDrawer({notify: false}) || layoutChanged;

        if (nextInputs !== this._lastInputsRef) {
            const inputsKey = nextInputs
                .map(d => `${d.id}:${d.name}:${d.iconName}:${d.active ? 1 : 0}`)
                .join('|');
            this._lastInputsRef = nextInputs;
            if (inputsKey !== this._lastInputsKey) {
                this._lastInputsKey = inputsKey;
                this._rebuildInputDrawer();
                if (this._inputDrawerExpanded && prevInputCount !== nextInputs.length)
                    layoutChanged = true;
            }
        }

        // Synchronize per-application audio mixer toggle & drawer
        const prevAppStreamCount = this._appStreams.length;
        const nextAppStreams = Array.isArray(appStreams) ? appStreams : [];
        const hasAppStreams = Boolean(available) && this._showAppVolumeMixer && nextAppStreams.length >= 1;
        this._appStreams = nextAppStreams;

        if (this._syncAppMixerToggleVisibility())
            layoutChanged = true;

        if (!hasAppStreams && this._appMixerDrawerExpanded)
            layoutChanged = this.collapseAppMixerDrawer({notify: false}) || layoutChanged;

        const nextStructureKey = hasAppStreams ? buildAppStreamStructureKey(nextAppStreams) : '';
        if (nextStructureKey !== this._lastAppStreamsStructureKey) {
            this._lastAppStreamsStructureKey = nextStructureKey;
            this._rebuildAppMixerDrawer();
            if (this._appMixerDrawerExpanded && prevAppStreamCount !== nextAppStreams.length)
                layoutChanged = true;
        } else if (hasAppStreams) {
            this._syncAppMixerRowsInPlace();
        }

        if (this._syncLayout())
            layoutChanged = true;

        return layoutChanged;
    }

    updateBrightness({available, level = 0, percentage = 0, iconName = DEFAULT_BRIGHTNESS_ICON} = {}) {
        if (this._destroyed || !isActorAlive(this.actor))
            return false;

        const isAvailable = Boolean(available);
        this._brightnessAvailable = isAvailable;
        this._brightnessSlider.reactive = isAvailable;
        this._brightnessIcon.icon_name = iconName || DEFAULT_BRIGHTNESS_ICON;
        this._brightnessSlider.accessible_name = `Brightness ${percentage}%`;

        this._syncingBrightness = true;
        this._brightnessSlider.value = level;
        this._syncingBrightness = false;

        return this._syncLayout();
    }

    updateNightLight({available = true, enabled = false} = {}) {
        if (this._destroyed || !isActorAlive(this.actor))
            return false;

        const isAvailable = Boolean(available);
        const isEnabled = Boolean(isAvailable && enabled);
        this._nightLightAvailable = isAvailable;
        this._nightLightEnabled = isEnabled;

        this._nightLightBtn.reactive = isAvailable;
        this._nightLightBtn.can_focus = isAvailable;
        this._nightLightBtn.accessible_name = isEnabled
            ? 'Turn Night Light off'
            : 'Turn Night Light on';

        if (isEnabled)
            this._nightLightBtn.add_style_class_name('nomon-island-night-light-btn-active');
        else
            this._nightLightBtn.remove_style_class_name('nomon-island-night-light-btn-active');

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

        let fallback = 0;
        if (this._controlsRow.visible)
            fallback += FALLBACK_ROW_HEIGHT;
        if (this._brightnessRow.visible)
            fallback += FALLBACK_BRIGHTNESS_ROW_HEIGHT;

        if (this._outputDrawerExpanded && this._outputDrawer.visible) {
            fallback += FALLBACK_DRAWER_HEADER_GAP +
                this._outputs.length * FALLBACK_DRAWER_ITEM_HEIGHT;
        } else if (this._inputDrawerExpanded && this._inputDrawer.visible) {
            fallback += FALLBACK_DRAWER_HEADER_GAP +
                this._inputs.length * FALLBACK_DRAWER_ITEM_HEIGHT;
        } else if (this._appMixerDrawerExpanded && this._appMixerDrawer.visible) {
            const appMixerRows = Math.max(1, Math.min(MAX_VISIBLE_APP_MIXER_ROWS, this._appStreams.length));
            fallback += FALLBACK_DRAWER_HEADER_GAP + appMixerRows * FALLBACK_APP_MIXER_ITEM_HEIGHT;
        } else if (this._bluetoothDrawerExpanded && this._bluetoothDrawer.visible) {
            const btRows = Math.max(1, this._btPairedDevices.length) + 1 + (this._btErrorMessage ? 1 : 0);
            fallback += FALLBACK_DRAWER_HEADER_GAP + btRows * FALLBACK_DRAWER_ITEM_HEIGHT;
        } else if (this._wifiDrawerExpanded && this._wifiDrawer.visible) {
            const wifiRows = Math.max(1, Math.min(8, this._wifiNetworks.length)) + 1;
            fallback += FALLBACK_DRAWER_HEADER_GAP + wifiRows * FALLBACK_DRAWER_ITEM_HEIGHT;
        } else if (this._powerProfileDrawerExpanded && this._powerProfileDrawer.visible) {
            const degradedExtra = formatPerformanceDegradedReason(
                this._powerProfileState.performanceDegraded
            ) ? 1 : 0;
            const ppRows = Math.max(1, this._powerProfiles.length) + degradedExtra;
            fallback += FALLBACK_DRAWER_HEADER_GAP + ppRows * FALLBACK_DRAWER_ITEM_HEIGHT;
        }
        return measurePreferredHeight(this.actor, Math.max(FALLBACK_ROW_HEIGHT, fallback), {forWidth});
    }
}
