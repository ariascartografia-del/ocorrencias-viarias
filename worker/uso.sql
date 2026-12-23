-- Contagem de envios por hora e por dia (sem guardar o endereço de internet).
CREATE TABLE IF NOT EXISTS uso (chave TEXT PRIMARY KEY, dia TEXT NOT NULL, n INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS uso_dia ON uso (dia);
