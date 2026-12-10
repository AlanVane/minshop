import { describe, expect, it } from 'vitest';
import {
  isShipmentShippedKind,
  shipmentShippedKind,
} from './outboxStore';

describe('shipment shipped notification kind', () => {
  it('carries the shipment public id so one order can queue several', () => {
    expect(shipmentShippedKind('shp_abc1234567')).toBe('order-shipped:shp_abc1234567');
    expect(isShipmentShippedKind('order-shipped:shp_abc1234567')).toBe(true);
  });

  it('does not confuse the legacy fixed kind with a package row', () => {
    expect(isShipmentShippedKind('order-shipped')).toBe(false);
    expect(isShipmentShippedKind('order-shipped:')).toBe(false);
    expect(isShipmentShippedKind('customer-receipt')).toBe(false);
  });
});
