import type { Lot, LotStatus } from "./types";

export function lotStatusLabel(status: LotStatus): string {
  if (status === "vendido") return "Vendido";
  if (status === "separado") return "Separado";
  return "Disponible";
}

export function lotFill(status: LotStatus, hovered = false): string {
  if (status === "vendido") return hovered ? "rgba(220,38,38,0.62)" : "rgba(220,38,38,0.45)";
  if (status === "separado") return hovered ? "rgba(245,158,11,0.72)" : "rgba(245,158,11,0.5)";
  return hovered ? "rgba(34,197,94,0.62)" : "rgba(34,197,94,0.42)";
}

export function lotStroke(lot: Pick<Lot, "status">, selected: boolean, hovered = false): string {
  if (selected) return "#ca8a04";
  if (hovered) return "#f5d48a";
  if (lot.status === "vendido") return "#991b1b";
  if (lot.status === "separado") return "#b45309";
  return "#15803d";
}
