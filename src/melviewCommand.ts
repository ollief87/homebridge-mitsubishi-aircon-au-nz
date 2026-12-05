import { API, HAP, CharacteristicValue, Logger } from 'homebridge';
import { MelviewMitsubishiHomebridgePlatform } from './platform.js';
import { Unit, WorkMode } from './data.js';

export interface Command {
  execute(): string;
  getUnitID(): string;
  getLocalCommandURL(): string;
  getLocalCommandBody(key: string): string;
}

export abstract class AbstractCommand implements Command {
  public readonly api: API;
  protected readonly hap: HAP;

  public constructor(protected value: CharacteristicValue,
    protected device: Unit,
    protected platform: MelviewMitsubishiHomebridgePlatform) {
    this.api = platform.api;
    this.hap = this.api.hap;
  }

  public abstract execute(): string;

  public getUnitID(): string {
    return this.device.unitid;
  }

  public getLocalCommandURL(): string {
    return 'http://' + this.device.capabilities!.localip + '/smart';
  }

  public getLocalCommandBody(key: string): string {
    return '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<ESV>' + key + '</ESV>';
  }
}

export class CommandPower extends AbstractCommand {
  public execute(): string {
    this.device.state!.power = this.value as number;
    //  this.platform.log.debug('COmmandPoser- before', this.device.power);\
    if (this.value === 1) {
      this.device.power = 'on';
    } else {
      this.device.power = 'off';
    }
    this.platform.log.debug('Unit Power: ', this.device.power);
    return 'PW' + this.value;
  }
}

export class CommandTargetHeaterCoolerState extends AbstractCommand {
  public execute(): string {
    switch (this.value) {
    case this.hap.Characteristic.TargetHeaterCoolerState.COOL:
        this.device.state!.setmode = WorkMode.COOL;
      return 'MD' + WorkMode.COOL;
    case this.hap.Characteristic.TargetHeaterCoolerState.HEAT:
        this.device.state!.setmode = WorkMode.HEAT;
      return 'MD' + WorkMode.HEAT;
    case this.hap.Characteristic.TargetHeaterCoolerState.AUTO:
        this.device.state!.setmode = WorkMode.AUTO;
      return 'MD' + WorkMode.AUTO;
    }
    return '';
  }
}

export class CommandTargetHumidifierDehumidifierState extends AbstractCommand {
  public execute(): string {
    switch (this.value) {
    case this.hap.Characteristic.TargetHumidifierDehumidifierState.DEHUMIDIFIER:
        this.device.state!.setmode = WorkMode.DRY;
      return 'MD' + WorkMode.DRY;
    }
    return '';
  }
}

// PATCHED (home-lab docs/patches): MELView fan codes per capabilities.fanstage, from
// Mitsubishi Wi-Fi Control's own fanStageInfo table (app.melview.net/js/ex.js; same table in
// jz-v/ha-melview and Mic238/melview-mitsubishi-au-nz). Lowest -> highest. 0 = Auto (only if
// hasautofan). Measured on a 3-stage PEAD-M71JAA 14 Nov 2026: app low/med/high = 2/3/5.
export const FAN_STAGES: Record<number, number[]> = { 1: [5], 2: [2, 5], 3: [2, 3, 5], 4: [2, 3, 5, 6], 5: [1, 2, 3, 5, 6] };
export function fanCodes(device: Unit | undefined): number[] | undefined {
  return FAN_STAGES[Number(device?.capabilities?.fanstage)];
}
// HomeKit % -> fan code: 0% = Auto (or lowest if no auto); otherwise split 1-100% into N equal bands.
export function fanCodeFor(device: Unit, pct: number): number {
  const codes = fanCodes(device)!;
  if (pct === 0) {
    return Number(device.capabilities?.hasautofan) === 1 ? 0 : codes[0];
  }
  const i = Math.min(codes.length - 1, Math.max(0, Math.ceil(pct * codes.length / 100) - 1));
  return codes[i];
}
// fan code -> HomeKit %: stage i of N reads (i+1)/N. Auto (0) reads as the lowest stage (Home
// has no "auto" speed). An off-table code (e.g. a stray 6 on a 3-stage unit) snaps to the
// nearest stage at or above it, else the top.
export function fanPercentFor(device: Unit, code: number): number {
  const codes = fanCodes(device)!;
  if (code === 0 && Number(device.capabilities?.hasautofan) === 1) {
    return 0; // Auto reads as 0% (AC/Dehumidifier: 0% = Auto). Fan Mode overrides this.
  }
  let i = codes.indexOf(code);
  if (i < 0) {
    i = code === 0 ? 0 : codes.findIndex(c => c >= code);
    if (i < 0) {
      i = codes.length - 1;
    }
  }
  // floor, not round: 2/3 must read 66% (not 67%) so it maps back to the SAME stage.
  return Math.floor((i + 1) * 100 / codes.length);
}
// PATCHED: ignore speed/auto WRITES for 5 s after Homebridge starts -- HomeKit re-sends
// characteristic values on reconnect, which can kick the unit to a different fan speed.
const STARTED_AT = Date.now();
export function inStartupGuard(log: Logger | undefined, what: string): boolean {
  if (Date.now() - STARTED_AT < 5000) {
    log?.info('Ignored', what, 'during 5 s startup guard');
    return true;
  }
  return false;
}

export class CommandRotationSpeed extends AbstractCommand {
  public execute(): string {
    // PATCHED: use the unit's real fan stages when known; stock 5-band mapping otherwise.
    if (fanCodes(this.device)) {
      this.device.state!.setfan = fanCodeFor(this.device, this.value as number);
      return 'FS' + this.device.state!.setfan;
    }
    if (this.value === 0) {
      this.device.state!.setfan = 0;
    } else if (this.value as number <= 20) {
      this.device.state!.setfan = 1;
    } else if (this.value as number <= 40) {
      this.device.state!.setfan = 2;
    } else if (this.value as number <= 60) {
      this.device.state!.setfan = 3;
    } else if (this.value as number <= 80) {
      this.device.state!.setfan = 5;
    } else {
      this.device.state!.setfan = 6;
    }
    return 'FS' + this.device.state!.setfan;
  }
}

export class CommandTemperature extends AbstractCommand {
  public execute(): string {
    this.device.state!.settemp = this.value as string;
    return 'TS' + this.device.state!.settemp;

  }
}

export class CommandZone extends AbstractCommand {
  public execute(): string {
    //this.device.state!.settemp = this.value as string;
    //this.device.state!.zones!['1'].status = this.value
    //this.platform.log.debug('CommandValue', this.value, this.device);
    //return 'Z21'
    return this.value as string;
  }
}
