"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { CourtPhoto } from "@/src/lib/court-catalogue";

export function CourtGallery({ photos, previous, next }: { photos: CourtPhoto[]; previous: string; next: string }) {
  const [index, setIndex] = useState(0);
  if (!photos.length) return null;
  const current = photos[index % photos.length];
  return (
    <figure className="court-gallery">
      <img src={current.url} alt={current.alt} width="1200" height="800" />
      {photos.length > 1 ? <div className="court-gallery-controls">
        <button type="button" title={previous} aria-label={previous} onClick={() => setIndex((index + photos.length - 1) % photos.length)}><ChevronLeft size={20} /></button>
        <span aria-live="polite">{index + 1} / {photos.length}</span>
        <button type="button" title={next} aria-label={next} onClick={() => setIndex((index + 1) % photos.length)}><ChevronRight size={20} /></button>
      </div> : null}
    </figure>
  );
}
