import { API, PlatformAccessory, CharacteristicValue, HAP, Service } from 'homebridge';
import { MelviewMitsubishiHomebridgePlatform } from './platform.js';
import { State, Unit, Zones } from './data.js';
import { CommandZone } from './melviewCommand.js';
import { MelviewService } from './melviewService.js';

export class ZoneAccessory {
  public readonly api: API;
  protected readonly hap: HAP;
  //private dryService?: DryService;
  //private acService: HeatCoolService;
  //protected service: Service;
  public melviewService?: MelviewService;
  public readonly accessories: PlatformAccessory[] = [];
  declare private zoneService: Service; // PATCHED (declare: no emitted field, as deployed)
  declare private lastPushed?: CharacteristicValue;

  constructor(
        public readonly platform: MelviewMitsubishiHomebridgePlatform,
        public readonly accessory: PlatformAccessory,
  ) {
    this.api = platform.api;
    this.hap = this.api.hap;

    const device: Unit = accessory.context.device;
        // set accessory information
        accessory.getService(this.hap.Service.AccessoryInformation)!
          .setCharacteristic(this.hap.Characteristic.Manufacturer, 'Mitsubishi Electric')
          .setCharacteristic(this.hap.Characteristic.Model, device.capabilities!.modelname)
          .setCharacteristic(this.hap.Characteristic.SerialNumber, device.unitid);

        let service = accessory.getService(this.hap.Service.Fanv2);
        this.platform.log.info('Device Found:', accessory.displayName, device.room, ' [COMPLETED]');
        // otherwise create a new device service (Fanv2)
        if (!service) {
          service = accessory.addService(this.hap.Service.Fanv2);
          //this.service = new this.service(this.Service.Switch)
        }
        this.zoneService = service; // PATCHED: kept for snap-back + sync
        //this.platform.log.info('DeviceList **POWER**', accessory, accessory.context.device.state.power);
        service.getCharacteristic(this.hap.Characteristic.Active)
          .onGet(this.handleOnGet.bind(this))
          .onSet(this.handleOnSet.bind(this));

        /*********************************************************
        * Polling for state change
        *********************************************************/
        setInterval(() => {
          this.platform.melviewService?.getStatus(
            this.accessory.context.device.unitid)
            .then(s => {
              // this.platform.log.debug('Updating Accessory State:',
              //   this.accessory.context.device.unitid);
              this.accessory.context.device.state = s;
              this.syncZoneTile(); // PATCHED
            })
            .catch(e => {
              this.platform.log.error('Unable to find accessory status. Check the network');
              this.platform.log.debug(e);
            });
        }, 5000);
  }

  async handleOnGetState(): Promise<CharacteristicValue> {
    this.platform.log.error('Triggered GET FanState');

    // set this to a valid value for Active
    const currentValue = '0';
    this.platform.log.debug('Triggered GET FanState', currentValue);
    //const currentValue = this.Characteristic.CurrentFanState.IDLE;
    //const currentValue = this.Characteristic.CurrentFanState.BLOWING_AIR;
    return currentValue;
  }

  async handleOnGet(): Promise<CharacteristicValue> {
    //passed through displayname
    const zonename = this.accessory.displayName;
    const zones: Zones[] = this.accessory.context.device.state.zones;
    //returns the stored zone information block based on name e.g. { zoneid: 1, status: 1, name: 'Dining' }
    const zoneinfo = zones.find(zone => zone.name === this.accessory.displayName);
    //Keep this please for troubleshooting
    /*
        this.platform.log.info('MAPPING CHECK - zones not !', zonename, this.accessory.context.device.state.zones);
        this.platform.log.info('find!', this.accessory.context.device.state.zones.find(zone => zone.name === this.accessory.displayName));
        this.platform.log.info('result!', zoneinfo.zoneid);
        */

    if (zoneinfo!.zoneid) {
      const zonearray = (zoneinfo!.zoneid - 1); // give array position as arrays start at 0
      if (this.accessory.context.device.state.power === 0) {
        return 0; //ac power off, Zones updated in app to off.
      } else { //power is on
        this.platform.log.debug('getZoneAccessoryState', zonename,
          (this.accessory.context.device.state!.zones![zonearray].status === 1) ? ': ON' : ': OFF');
        return this.accessory.context.device.state!.zones![zonearray].status;
      }
    } else { //zoneid is undefined
      this.platform.log.error('** UNDEFINED ZoneAccessory onGet(), Unable to find zone, Zone status has been set off but may be on **');
      return 0;
    }
  }

  /**
    * Handle requests to set the "On" characteristic
    */
  // PATCHED (home-lab docs/patches): the main unit's live power state. Read from the MAIN
  // accessory (updated instantly by commands), not this zone's own 5 s-polled copy, so
  // "AC on, then zone on" straight away is not wrongly refused.
  unitPower(): number | undefined {
    const mainUuid = this.api.hap.uuid.generate(this.accessory.context.device.unitid);
    const main = this.platform.accessories.find(a => a.UUID === mainUuid);
    const st = main?.context?.device?.state ?? this.accessory.context.device.state;
    return st?.power;
  }

  // PATCHED: push the zone tile when it changes: ON only if the unit is on AND the zone is
  // open. Upstream only updated zones when the MAIN control's power was toggled, so turning
  // the unit on/off from the Dehumidifier/Fan tiles or the Mitsubishi app left zones stale.
  syncZoneTile(): void {
    const st: State | undefined = this.accessory.context.device.state;
    const z = st?.zones?.find(zone => zone.name === this.accessory.displayName);
    if (!z) {
      return;
    }
    const v = this.unitPower() === 1 ? z.status : 0;
    if (this.lastPushed !== v) {
      this.lastPushed = v;
      this.zoneService.updateCharacteristic(this.hap.Characteristic.Active, v);
    }
  }

  async handleOnSet(value: CharacteristicValue) {
    // PATCHED: a zone can't be turned ON while the unit is off -- don't send the command,
    // and snap the tile back to off. Turning a zone OFF is still allowed (closes it).
    if (value === 1 && this.unitPower() === 0) {
      this.platform.log.info('Zone', this.accessory.displayName, 'ON ignored: unit is off');
      setTimeout(() => {
        this.lastPushed = 0;
        this.zoneService.updateCharacteristic(this.hap.Characteristic.Active, 0);
      }, 1000);
      return;
    }
    //returns the stored zone information block based on name e.g. { zoneid: 1, status: 1, name: 'Dining' }
    const zones: Zones[] = this.accessory.context.device.state.zones;
    const zoneinfo = zones.find(zone => zone.name === this.accessory.displayName);
    //const newValue = Zonelookup[this.accessory.displayName]+ +value;
    //We are wanting to send command e.g. 'Z11' for 'Z'(zoneid)(1=on; 0=off)
    if (zoneinfo!.zoneid) {//undefined
      const newValue = 'Z' + zoneinfo!.zoneid + +value;
      this.platform.log.debug('setZoneAccessoryState:', this.accessory.displayName, (value === 1) ? ': ON' : ': OFF (', newValue, ')');

      await this.platform.melviewService?.command(
        new CommandZone(newValue, this.accessory.context.device, this.platform));
    } else {
      this.platform.log.error('** UNDEFINED ZoneAccessory onSet(), Unable to find zone, Zone status has not been set **');
    }
  }
}
