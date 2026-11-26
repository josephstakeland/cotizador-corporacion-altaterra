-- Agrega el estado "separado" entre disponible y vendido.
-- ADD VALUE no usa el valor nuevo en esta misma migración.
alter type public.lot_status add value if not exists 'separado' before 'vendido';
