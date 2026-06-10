import { useState } from 'react';
import type { Cluster, Rgb } from '../api';
import { dominantDisplay, inkOn, pct, rgbCss } from '../color';

export interface GroupSlot {
  name: string;
  clusterIds: number[];
}

interface Props {
  clusters: Cluster[];
  slots: GroupSlot[]; // always 4: Outline + Color 1..3
  disabled: boolean;
  onMove: (clusterId: number, slotIndex: number) => void;
}

const OUTLINE_FALLBACK: Rgb = [10, 10, 10];

export default function GroupMapper({ clusters, slots, disabled, onMove }: Props) {
  const [selected, setSelected] = useState<number | null>(null);

  const slotOf = (clusterId: number): number =>
    slots.findIndex((s) => s.clusterIds.includes(clusterId));

  const handleClusterClick = (id: number) => {
    if (disabled) return;
    setSelected((cur) => (cur === id ? null : id));
  };

  const handleSlotClick = (slotIndex: number) => {
    if (disabled || selected === null) return;
    onMove(selected, slotIndex);
    setSelected(null);
  };

  const handleDrop = (slotIndex: number, e: React.DragEvent) => {
    e.preventDefault();
    if (disabled) return;
    const raw = e.dataTransfer.getData('text/cluster-id');
    const id = Number(raw);
    if (raw !== '' && Number.isFinite(id)) onMove(id, slotIndex);
    setSelected(null);
  };

  return (
    <div className="mapper" data-picking={selected !== null || undefined}>
      <div className="mapper-palette">
        <div className="mapper-palette-head">
          <span className="micro-label">EXTRACTED PALETTE</span>
          <span className="mapper-hint" aria-live="polite">
            {selected !== null
              ? '→ now click a destination slot below'
              : 'click a swatch, then a slot — or drag it'}
          </span>
        </div>
        <div className="swatch-row">
          {clusters.map((c) => {
            const home = slotOf(c.id);
            return (
              <button
                key={c.id}
                type="button"
                className={`swatch${selected === c.id ? ' is-selected' : ''}`}
                style={{ background: rgbCss(c.rgb), color: inkOn(c.rgb) }}
                disabled={disabled}
                draggable={!disabled}
                onDragStart={(e) => {
                  e.dataTransfer.setData('text/cluster-id', String(c.id));
                  setSelected(c.id);
                }}
                onDragEnd={() => setSelected(null)}
                onClick={() => handleClusterClick(c.id)}
                title={`cluster ${c.id} · ${pct(c.share)} of artwork · in ${home >= 0 ? (slots[home]?.name ?? '?') : 'no slot'}`}
              >
                <span className="swatch-share">{pct(c.share)}</span>
                <span className="swatch-slot">{home >= 0 ? `S${home + 1}` : '—'}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="slot-grid">
        {slots.map((slot, i) => {
          const isOutline = i === 0;
          const members = clusters.filter((c) => slot.clusterIds.includes(c.id));
          const share = members.reduce((a, c) => a + c.share, 0);
          const display = dominantDisplay(slot.clusterIds, clusters, OUTLINE_FALLBACK);
          const empty = members.length === 0;
          return (
            <button
              key={slot.name}
              type="button"
              className={`slot${isOutline ? ' slot-outline' : ''}${empty ? ' is-empty' : ''}`}
              disabled={disabled}
              onClick={() => handleSlotClick(i)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => handleDrop(i, e)}
              aria-label={`Filament slot ${i + 1}: ${slot.name}`}
            >
              <span className="slot-head">
                <span className="slot-no">{i + 1}</span>
                <span className="slot-disc" style={{ background: empty && !isOutline ? 'transparent' : rgbCss(display) }} />
                <span className="slot-name">{slot.name}</span>
                <span className="slot-share">{empty ? (isOutline ? '' : 'empty') : pct(share)}</span>
              </span>
              <span className="slot-sub">
                {isOutline ? 'black outline + backing · always first' : empty ? 'unused — fewer filaments is fine' : `${members.length} cluster${members.length > 1 ? 's' : ''}`}
              </span>
              <span className="slot-chips">
                {members.map((c) => (
                  <span
                    key={c.id}
                    role="button"
                    tabIndex={disabled ? -1 : 0}
                    className={`chip${selected === c.id ? ' is-selected' : ''}`}
                    style={{ background: rgbCss(c.rgb) }}
                    title={`cluster ${c.id} · ${pct(c.share)}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleClusterClick(c.id);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        handleClusterClick(c.id);
                      }
                    }}
                  />
                ))}
              </span>
            </button>
          );
        })}
      </div>
      <p className="mapper-foot">
        The AMS has <strong>4 filament slots</strong>: slot 1 is always the outline + backing;
        slots 2–4 hold color groups. Every extracted color belongs to exactly one slot — merge
        similar shades into one slot to print with fewer filaments.
      </p>
    </div>
  );
}
