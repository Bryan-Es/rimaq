-- Los comprobantes recibidos también generan un aviso para el equipo.
ALTER TABLE avisos DROP CONSTRAINT avisos_tipo_check;
ALTER TABLE avisos ADD CONSTRAINT avisos_tipo_check CHECK (tipo IN ('consulta', 'transferencia', 'error', 'comprobante'));
