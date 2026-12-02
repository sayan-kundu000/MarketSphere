'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Boxes, Clock, Truck } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { useAuth } from '@/components/AuthContext';

export default function WarehousePage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [msg, setMsg] = useState<string | null>(null);
  const canAccess = user && (user.role === 'warehouse_operator' || user.role === 'admin');

  const invQuery = useQuery({
    queryKey: ['wh-inventory'],
    queryFn: () =>
      apiFetch<{
        levels: Array<{
          sku_id: string;
          warehouse_id: string;
          sku_code: string;
          product_title: string;
          warehouse_code: string;
          on_hand: number;
          reserved: number;
          available: number;
        }>;
      }>('/api/v1/warehouse/inventory'),
    enabled: Boolean(canAccess),
  });

  const resQuery = useQuery({
    queryKey: ['wh-reservations'],
    queryFn: () =>
      apiFetch<
        Array<{
          id: string;
          sku_code: string;
          order_number: string;
          quantity: number;
          status: string;
          expires_at: string;
        }>
      >('/api/v1/warehouse/reservations'),
    enabled: Boolean(canAccess),
  });

  const fulfillQuery = useQuery({
    queryKey: ['wh-fulfillments'],
    queryFn: () =>
      apiFetch<
        Array<{
          id: string;
          suborder_number: string;
          order_number: string;
          store_name: string;
          status: string;
          shipment: { tracking_number: string; status: string } | null;
        }>
      >('/api/v1/warehouse/fulfillments'),
    enabled: Boolean(canAccess),
  });

  const adjustMutation = useMutation({
    mutationFn: (payload: { skuId: string; warehouseId: string; deltaOnHand: number }) =>
      apiFetch('/api/v1/warehouse/adjust', {
        method: 'POST',
        body: JSON.stringify({
          ...payload,
          movementType: 'restock',
          notes: 'Warehouse cycle count restock',
        }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['wh-inventory'] });
      setMsg('Inventory adjusted and recorded in stock_ledger.');
    },
    onError: (e: Error) => setMsg(e.message),
  });

  const sweepMutation = useMutation({
    mutationFn: () => apiFetch('/api/v1/warehouse/reservations/sweep', { method: 'POST' }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['wh-reservations'] });
      queryClient.invalidateQueries({ queryKey: ['wh-inventory'] });
      setMsg(`Sweep complete: ${JSON.stringify(res.data)}`);
    },
  });

  const shipMutation = useMutation({
    mutationFn: (suborderId: string) =>
      apiFetch(`/api/v1/warehouse/suborders/${suborderId}/ship`, { method: 'POST', body: '{}' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['wh-fulfillments'] });
      setMsg('Shipping label generated and suborder marked shipped.');
    },
  });

  const callbackMutation = useMutation({
    mutationFn: (payload: { trackingNumber: string; status: string; simulateTransientFailure?: boolean }) =>
      apiFetch('/api/v1/webhooks/sandbox/simulate-shipping', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['wh-fulfillments'] });
      setMsg('Carrier callback processed cleanly.');
    },
    onError: (e: Error) => setMsg(`Simulated Callback Error (queued for retry): ${e.message}`),
  });

  if (!canAccess) {
    return (
      <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center">
        <Boxes className="mx-auto mb-3 h-10 w-10 text-indigo-500" />
        <h1 className="text-xl font-bold">Warehouse Operator Console</h1>
        <p className="mt-1 text-sm text-slate-600">
          Switch role to <strong>Warehouse Operator</strong> or <strong>Admin</strong> in the header.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold text-slate-900">Warehouse Inventory & Fulfillment</h1>
        <button
          type="button"
          onClick={() => sweepMutation.mutate()}
          className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
        >
          <Clock className="h-4 w-4" />
          Sweep Expired Reservations
        </button>
      </div>

      {msg && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-xs font-mono text-indigo-900">
          {msg}
        </div>
      )}

      {/* Fulfillments */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-slate-900">
          <Truck className="h-4 w-4 text-indigo-600" />
          Pack, Ship & Carrier Sandbox Callbacks
        </h2>
        <div className="space-y-3">
          {(fulfillQuery.data?.data ?? []).map((f) => (
            <div key={f.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 p-3 text-xs">
              <div>
                <span className="font-mono font-bold text-slate-900">{f.suborder_number}</span> ({f.store_name}) •{' '}
                <span className="font-semibold uppercase text-indigo-700">{f.status}</span>
                {f.shipment && (
                  <span className="ml-2 text-emerald-700">
                    Tracking: {f.shipment.tracking_number} ({f.shipment.status})
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {f.status === 'confirmed' && (
                  <button
                    type="button"
                    onClick={() => shipMutation.mutate(f.id)}
                    className="rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-700"
                  >
                    Create Label & Ship
                  </button>
                )}
                {f.shipment && f.shipment.status !== 'delivered' && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        callbackMutation.mutate({
                          trackingNumber: f.shipment!.tracking_number,
                          status: 'delivered',
                        })
                      }
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700"
                    >
                      Callback: Delivered
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        callbackMutation.mutate({
                          trackingNumber: f.shipment!.tracking_number,
                          status: 'in_transit',
                          simulateTransientFailure: true,
                        })
                      }
                      className="rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700"
                    >
                      Simulate Callback 502 Failure
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Stock Levels */}
      <section className="overflow-x-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="mb-3 text-base font-bold text-slate-900">Warehouse Stock Levels</h2>
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 text-slate-500">
              <th className="py-2">SKU</th>
              <th>Product</th>
              <th>Warehouse</th>
              <th>On Hand</th>
              <th>Reserved</th>
              <th>Available</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {(invQuery.data?.data?.levels ?? []).map((lvl) => (
              <tr key={`${lvl.sku_id}-${lvl.warehouse_id}`}>
                <td className="py-2 font-mono font-bold">{lvl.sku_code}</td>
                <td>{lvl.product_title}</td>
                <td>{lvl.warehouse_code}</td>
                <td>{lvl.on_hand}</td>
                <td>{lvl.reserved}</td>
                <td className="font-bold text-emerald-700">{lvl.available}</td>
                <td>
                  <button
                    type="button"
                    onClick={() =>
                      adjustMutation.mutate({
                        skuId: lvl.sku_id,
                        warehouseId: lvl.warehouse_id,
                        deltaOnHand: 5,
                      })
                    }
                    className="rounded-lg border border-slate-200 px-2.5 py-1 font-semibold hover:bg-slate-100"
                  >
                    +5 Restock
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {/* Active & Historical Reservations */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="mb-3 text-base font-bold text-slate-900">Recent Stock Reservations</h2>
        <div className="space-y-2 text-xs">
          {(resQuery.data?.data ?? []).slice(0, 12).map((r) => (
            <div key={r.id} className="flex justify-between rounded-xl bg-slate-50 p-2.5">
              <span>
                <strong className="font-mono">{r.sku_code}</strong> • Order {r.order_number} • Qty {r.quantity}
              </span>
              <span className="font-bold uppercase text-indigo-700">{r.status}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
