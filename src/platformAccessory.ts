import { API, PlatformAccessory, HAP, CharacteristicValue } from 'homebridge';
import { MelviewMitsubishiHomebridgePlatform } from './platform.js';
import { State, Unit } from './data.js';
import { HeatCoolService } from './services/heatCoolService.js';
import { DryService } from './services/dryService.js';
import { FanService } from './services/fanService.js';
import { fanCodes, fanPercentFor } from './melviewCommand.js';
import { AbstractService } from './services/abstractService.js';

/**
 * Platform Accessory
 * An instance of this class is created for each accessory your platform registers
 * Each accessory may expose multiple services of different service types.
 */

export class MelviewMitsubishiPlatformAccessory {
  public readonly api: API;
  protected readonly hap: HAP;
  private dryService?: DryService;
  private acService: HeatCoolService;
  // PATCHED (declare: no emitted fields, as deployed)
  declare private fanService?: FanService;
  declare private lastFan?: number;
  declare private lastPushed?: Map<AbstractService, number>;

  constructor(
    private readonly platform: MelviewMitsubishiHomebridgePlatform,
    private readonly accessory: PlatformAccessory,
  ) {
    this.api = platform.api;
    this.hap = this.api.hap;

    const device: Unit = accessory.context.device;
    this.platform.log.info('melview-device-logging***:', device);
    // set accessory information
    this.accessory.getService(this.hap.Service.AccessoryInformation)!
      .setCharacteristic(this.hap.Characteristic.Manufacturer, 'Mitsubishi Electric')
      .setCharacteristic(this.hap.Characteristic.Model, device.capabilities!.modelname)
      .setCharacteristic(this.hap.Characteristic.SerialNumber, device.unitid);

    /*********************************************************
     * HEATER & Cooler Capability
     * see https://developers.homebridge.io/#/service/HeaterCooler
     *********************************************************/
    this.acService = new HeatCoolService(this.platform, this.accessory);
    this.platform.log.info('HEAT/COOL Capability:', device.room, ' [COMPLETED]');

    /*********************************************************
     * Dehumidifier Capability
     * https://developers.homebridge.io/#/service/HumidifierDehumidifier
     *********************************************************/
    // PATCHED (home-lab docs/patches): upstream tested accessory.context.dry, which
    // nothing ever sets, so the "Enable Dry Mode" config option was a no-op.
    if (this.platform.config.dry) {
      if (device.capabilities?.hasdrymode === 1) {
        this.dryService = new DryService(this.platform, this.accessory);
        this.platform.log.info('DRY Capability:', device.room, ' [COMPLETED]');
      } else {
        this.platform.log.info('DRY Capability:', device.room, ' [UNAVAILABLE]');
      }
    }

    // PATCHED (home-lab docs/patches): expose FAN-only mode as a Fanv2 service.
    if (this.platform.config.fan) {
      this.fanService = new FanService(this.platform, this.accessory);
      this.platform.log.info('FAN Capability:', device.room, ' [COMPLETED]');
    }

    // PATCHED (home-lab docs/patches): label each control from the unit name (device.room)
    // so Home shows "<room> AC" / "<room> Dehumidifier" / "<room> Fan Mode" instead of
    // unlabelled pickers. A rename made in the Home app is kept (stored in context).
    this.labelService(this.acService, 'ac', device.room + ' AC');
    this.labelService(this.dryService, 'dry', device.room + ' Dehumidifier');
    this.labelService(this.fanService, 'fan', device.room + ' Fan Mode');

    /*********************************************************
     * Polling for state change
     *********************************************************/

    setInterval(() => {
      this.platform.melviewService?.getStatus(
        this.accessory.context.device.unitid)
        .then(s => {
          //this.accessory.context.device.unitid);
          this.accessory.context.device.state = s;
          this.syncModeTiles(); // PATCHED
        })
        .catch(e => {
          this.platform.log.error('Unable to find accessory status. Check the network');
          this.platform.log.debug(e);
        });
    }, 5000);
  }

  // PATCHED: set ConfiguredName once from the default label; if the user renames the
  // control in Home, remember that and re-use it on every restart instead of the default.
  labelService(svc: AbstractService | undefined, key: string, label: string): void {
    if (!svc) {
      return;
    }
    const C = this.hap.Characteristic;
    const s = svc.getService();
    const names = this.accessory.context.configuredNames = this.accessory.context.configuredNames || {};
    if (!s.testCharacteristic(C.ConfiguredName)) {
      s.addCharacteristic(C.ConfiguredName);
    }
    s.getCharacteristic(C.ConfiguredName)
      .onSet((v: CharacteristicValue) => {
        names[key] = v;
        this.platform.log.info('Control renamed in Home:', key, '->', v);
      })
      .updateValue(names[key] ?? label);
  }

  // PATCHED (home-lab docs/patches): the unit has ONE mode, but upstream never pushed state
  // to HomeKit, so after a mode change the other tiles kept showing stale "on" until Home
  // re-queried. Push each tile's Active when it changes (not every poll: no event spam), and
  // remember the last heat/cool/auto mode (also catches changes made in the Mitsubishi app).
  syncModeTiles(): void {
    const st: State | undefined = this.accessory.context.device.state;
    if (!st) {
      return;
    }
    const C = this.hap.Characteristic;
    const m = st.setmode;
    const on = st.power === 1;
    // PATCHED (diagnostic): log the unit's reported fan code when it changes.
    if (this.lastFan !== st.setfan) {
      this.lastFan = st.setfan;
      this.platform.log.info('Fan speed reported:', st.setfan, '(mode', m, ', power', st.power, ')');
      if (st.setfan !== 0 && fanCodes(this.accessory.context.device)) {
        this.accessory.context.lastManualFanPct = fanPercentFor(this.accessory.context.device, st.setfan);
      }
      const tfs = this.fanService?.getService().testCharacteristic(C.TargetFanState) ?
        this.fanService!.getService().getCharacteristic(C.TargetFanState) : undefined;
      tfs?.updateValue(st.setfan === 0 ? C.TargetFanState.AUTO : C.TargetFanState.MANUAL);
    }
    if (m === 1 || m === 3 || m === 8) {
      this.accessory.context.lastHeatCoolTarget = m === 1 ? C.TargetHeaterCoolerState.HEAT :
        m === 3 ? C.TargetHeaterCoolerState.COOL : C.TargetHeaterCoolerState.AUTO;
    }
    const want: [AbstractService | undefined, boolean][] = [
      [this.acService, on && (m === 1 || m === 3 || m === 8)],
      [this.dryService, on && m === 2],
      [this.fanService, on && m === 7],
    ];
    this.lastPushed = this.lastPushed || new Map();
    for (const [svc, active] of want) {
      if (!svc) {
        continue;
      }
      const v = active ? C.Active.ACTIVE : C.Active.INACTIVE;
      if (this.lastPushed.get(svc) !== v) {
        this.lastPushed.set(svc, v);
        svc.getService().updateCharacteristic(C.Active, v);
      }
    }
  }
}
