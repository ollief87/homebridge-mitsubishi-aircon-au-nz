import { MelviewMitsubishiHomebridgePlatform } from '../platform.js';
import { CharacteristicValue, PlatformAccessory, Service } from 'homebridge';
import { WorkMode } from '../data.js';
import { AbstractService } from './abstractService.js';
import { HeatCoolService } from './heatCoolService.js';
import {
  CommandPower, CommandRotationSpeed,
  CommandTargetHumidifierDehumidifierState,
  inStartupGuard,
} from '../melviewCommand.js';
import { WithUUID } from 'hap-nodejs';

export class DryService extends AbstractService {
  public constructor(
    protected readonly platform: MelviewMitsubishiHomebridgePlatform,
    protected readonly accessory: PlatformAccessory,
  ) {
    super(platform, accessory);

    this.service.getCharacteristic(this.hap.Characteristic.CurrentHumidifierDehumidifierState)
      .onGet(this.getCurrentHumidifierDehumidifierState.bind(this));

    // PATCHED: dehumidify is the only target the AC supports; without this Home offers
    // Humidifier/Auto too, and picking either silently does nothing.
    this.service.getCharacteristic(this.hap.Characteristic.TargetHumidifierDehumidifierState)
      .setProps({ validValues: [this.hap.Characteristic.TargetHumidifierDehumidifierState.DEHUMIDIFIER] })
      .onSet(this.setTargetHumidifierDehumidifierState.bind(this))
      .onGet(this.getTargetHumidifierDehumidifierState.bind(this));
    // this.service.getCharacteristic(this.platform.Characteristic.TargetHumidifierDehumidifierState).props
    //     .minValue = this.characteristic.TargetHumidifierDehumidifierState.DEHUMIDIFIER;
    // this.service.getCharacteristic(this.platform.Characteristic.TargetHumidifierDehumidifierState).props
    //     .maxValue = this.characteristic.TargetHumidifierDehumidifierState.DEHUMIDIFIER;
    // this.service.getCharacteristic(this.platform.Characteristic.TargetHumidifierDehumidifierState).props
    //     .validValues = [this.characteristic.TargetHumidifierDehumidifierState.DEHUMIDIFIER];
  }

  async getActive(): Promise<CharacteristicValue> {
    this.log.info('GET DRY ACITVE [', this.getDeviceName(), '] =', this.device.state!.power, 'DRY =', this.device.state?.setmode);
    // PATCHED: upstream also returned ACTIVE for COOL/HEAT, so the dehumidifier tile
    // showed "on" whenever the AC was cooling or heating. Only DRY counts.
    switch (this.device.state?.setmode) {
    case WorkMode.DRY:
      return this.device.state!.power === 0 ?
        this.hap.Characteristic.Active.INACTIVE :
        this.hap.Characteristic.Active.ACTIVE;
    default:
      return this.hap.Characteristic.Active.INACTIVE;
    }
  }

  async setActive(value: CharacteristicValue) {
    // PATCHED: Home re-sends Active=1 with every slider move; skip it if already on in DRY.
    if (value === 1 && this.device.state?.power === 1 && this.device.state?.setmode === WorkMode.DRY) {
      this.log.debug('Dehumidifier ON skipped: already on in DRY');
      return;
    }
    this.log.info('Setting', this.getDeviceName(), '=', value === 0 ? 'OFF' : 'ON');
    // PATCHED: upstream sent PW0+MD2 on "off" regardless of mode, so turning the
    // dehumidifier off (e.g. from a scene) while the AC was cooling powered the AC off
    // and left it in DRY. Only power off if the unit is actually in DRY.
    if (value === 0) {
      if (this.device.state?.setmode === WorkMode.DRY) {
        this.platform.melviewService?.command(
          new CommandPower(0, this.device, this.platform));
      } else {
        this.log.info('Dehumidifier OFF ignored (unit is in mode', this.device.state?.setmode, ')');
      }
      return;
    }
    this.platform.melviewService?.command(
      new CommandPower(value, this.device, this.platform),
      new CommandTargetHumidifierDehumidifierState(
        this.hap.Characteristic.TargetHumidifierDehumidifierState.DEHUMIDIFIER,
        this.device,
        this.platform));
  }

  protected getServiceType<T extends WithUUID<typeof Service>>(): T {
    return this.hap.Service.HumidifierDehumidifier as T;
  }

  protected getDeviceRoom(): string {
    return this.device.room + ' Dehumidifier';
  }

  protected getDeviceName(): string {
    return this.device.name!;
  }

  async getCurrentHumidifierDehumidifierState(): Promise<CharacteristicValue> {
    const mode = this.device.state!.setmode;
    const c = this.platform.api.hap.Characteristic;
    if (this.device.state?.power === 0) {
      return c.CurrentHumidifierDehumidifierState.INACTIVE;
    }
    switch (mode) {
    case WorkMode.DRY:
      return c.CurrentHumidifierDehumidifierState.DEHUMIDIFYING;
    default:
      return c.CurrentHumidifierDehumidifierState.IDLE;

    }
  }

  async setTargetHumidifierDehumidifierState(value: CharacteristicValue) {
    this.log.info('Set ', this.device.room, '=', 'DRY');
    this.platform.melviewService?.command(
      new CommandTargetHumidifierDehumidifierState(value, this.device, this.platform));
  }

  async getTargetHumidifierDehumidifierState(): Promise<CharacteristicValue> {
    return this.characteristic.TargetHumidifierDehumidifierState.DEHUMIDIFIER;
  }

  async setRotationSpeed(value: CharacteristicValue) {
    // PATCHED: Home treats 0% on this tile as OFF (it sends Active=0 too); a 0 speed write
    // would set the unit's SHARED fan setting to Auto on the way down, so ignore it.
    if (value === 0 || inStartupGuard(this.platform.log, 'Dehumidifier RotationSpeed ' + value)) {
      return; // PATCHED
    }
    this.platform.log.debug('RotationSpeed ->', value);
    this.platform.melviewService?.command(
      new CommandRotationSpeed(value, this.device, this.platform));
  }

  // PATCHED: delegate to HeatCoolService so all three sliders share one mapping.
  async getRotationSpeed(): Promise<CharacteristicValue> {
    return HeatCoolService.prototype.getRotationSpeed.call(this as unknown as HeatCoolService);
  }
}
