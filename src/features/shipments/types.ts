/**
 * Shared shipment shapes. Kept separate from the write module so the customer
 * order page can import read-only types without pulling the admin write path
 * into the storefront graph.
 */

export type ShipmentStatus = 'pending' | 'shipped' | 'cancelled';

export interface Shipment {
  id: number;
  public_id: string;
  order_id: number;
  status: ShipmentStatus;
  carrier: string | null;
  tracking_number: string | null;
  label_url: string | null;
  shipped_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ShipmentItemLine {
  shipment_id: number;
  order_item_id: number;
  quantity: number;
  name: string;
  ordered_quantity: number;
  product_id: number | null;
  price_cents: number;
}

export interface RemainingOrderItem {
  order_item_id: number;
  name: string;
  ordered_quantity: number;
  allocated_quantity: number;
  remaining_quantity: number;
}

export interface OrderShipmentSummary {
  shipment_count: number;
  shipped_units: number;
  shippable_units: number;
}
