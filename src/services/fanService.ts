// PATCHED (home-lab docs/patches): new file. Exposes the AC's FAN-only mode (MD7) as a
// HomeKit Fanv2 service on the main unit accessory. Upstream defines WorkMode.FAN but
// never sends it.
import { Unit, WorkMode } from '../data.js';
import { MelviewMitsubishiHomebridgePlatform } from '../platform.js';
import { CharacteristicValue, PlatformAccessory, Service } from 'homebridge';
import { AbstractService } from './abstractService.js';
import { HeatCoolService } from './heatCoolService.js';
import { Command, CommandPower, CommandRotationSpeed, inStartupGuard } from '../melviewCommand.js';
import { WithUUID } from 'hap-nodejs';

class CommandFanMode {
  declare private readonly device: Unit;
  constructor(device: Unit) {
    this.device = device;
  }

  getUnitID(): string {
    return this.device.unitid;
  }

  getLocalCommandBody(key: string): string {
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + '<ESV>' + key + '</ESV>';
  }

  execute(): string {
    this.device.state!.setmode = WorkMode.FAN;
    return 'MD' + WorkMode.FAN;
  }
}

export class FanService extends AbstractService {
  public constructor(
    protected readonly platform: MelviewMitsubishiHomebridgePlatform,
    protected readonly accessory: PlatformAccessory,
  ) {
    super(platform, accessory);
    // AbstractService names the service after device.name ("Bexley"); give it its own name.
    this.service.setCharacteristic(this.hap.Characteristic.Name, this.device.room + ' Fan Mode');
    // Fan Auto/Manual (HomeKit TargetFanState: MANUAL=0, AUTO=1). Only if the unit has auto fan.
    if (Number(this.device.capabilities?.hasautofan) === 1) {
      this.service.getCharacteristic(this.hap.Characteristic.TargetFanState)
        .onGet(this.getTargetFanState.bind(this))
        .onSet(this.setTargetFanState.bind(this));
    }
  }

  // Last manual speed (%), persisted; Manual restores it. Default = middle-ish (66%).
  get lastManualPct(): number {
    return this.accessory.context.lastManualFanPct ?? 66;
  }

  set lastManualPct(v: number) {
    this.accessory.context.lastManualFanPct = v;
  }

  async getTargetFanState(): Promise<CharacteristicValue> {
    return this.device.state?.setfan === 0 ?
      this.hap.Characteristic.TargetFanState.AUTO : this.hap.Characteristic.TargetFanState.MANUAL;
  }

  async setTargetFanState(value: CharacteristicValue) {
    if (inStartupGuard(this.log, 'Fan Auto/Manual ' + value)) {
      return;
    }
    const pct = value === this.hap.Characteristic.TargetFanState.AUTO ? 0 : this.lastManualPct;
    this.log.info('Set', this.device.room, 'fan =', pct === 0 ? 'AUTO' : 'MANUAL ' + pct + '%');
    await this.platform.melviewService?.command(new CommandRotationSpeed(pct, this.device, this.platform));
  }

  protected getServiceType<T extends WithUUID<typeof Service>>(): T {
    return this.hap.Service.Fanv2 as T;
  }

  protected getDeviceRoom(): string {
    return this.device.room + ' Fan Mode';
  }

  protected getDeviceName(): string {
    return this.device.room + ' Fan Mode';
  }

  async getActive(): Promise<CharacteristicValue> {
    return (this.device.state?.power === 1 && this.device.state?.setmode === WorkMode.FAN) ?
      this.hap.Characteristic.Active.ACTIVE :
      this.hap.Characteristic.Active.INACTIVE;
  }

  async setActive(value: CharacteristicValue) {
    // Home re-sends Active=1 with every slider move; skip it if already on in FAN.
    if (value === this.hap.Characteristic.Active.ACTIVE && this.device.state?.power === 1 && this.device.state?.setmode === WorkMode.FAN) {
      this.log.debug('Fan Mode ON skipped: already on in FAN');
      return;
    }
    if (value === this.hap.Characteristic.Active.ACTIVE) {
      this.log.info('Set', this.device.room, '= FAN mode ON');
      await this.platform.melviewService?.command(new CommandPower(1, this.device, this.platform), new CommandFanMode(this.device) as unknown as Command);
      return;
    }
    // Only power the unit off if it is actually in fan mode -- "fan off" from a scene
    // must not kill the AC while it is cooling or heating.
    if (this.device.state?.setmode === WorkMode.FAN) {
      this.log.info('Set', this.device.room, '= FAN mode OFF (powering unit off)');
      await this.platform.melviewService?.command(new CommandPower(0, this.device, this.platform));
    } else {
      this.log.info('Set', this.device.room, '= FAN mode OFF ignored (unit is in mode', this.device.state?.setmode, ')');
    }
  }

  // Fan speed: same mapping as heat/cool, but on THIS tile 0% means OFF (Home sends Active=0),
  // never Auto -- Auto is the TargetFanState control. A 0 write is ignored here.
  async setRotationSpeed(value: CharacteristicValue) {
    if (value === 0 || inStartupGuard(this.log, 'Fan RotationSpeed ' + value)) {
      return;
    }
    this.lastManualPct = value as number;
    await this.platform.melviewService?.command(new CommandRotationSpeed(value, this.device, this.platform));
  }

  async getRotationSpeed(): Promise<CharacteristicValue> {
    const fan = this.device.state?.setfan;
    if (fan === 0) {
      return this.lastManualPct; // in Auto: show the last manual position, not 0 (= off)
    }
    return HeatCoolService.prototype.getRotationSpeed.call(this as unknown as HeatCoolService);
  }
}
