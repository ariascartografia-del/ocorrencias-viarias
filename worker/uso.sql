-- Contagem de envios por hora e por dia (sem guardar o endereço de internet).
CREATE TABLE IF NOT EXISTS uso (chave TEXT PRIMARY KEY, dia TEXT NOT NULL, n INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS uso_dia ON uso (dia);

-- Visitantes por dia: celular (1) ou computador (0) e dias desde a visita anterior (31 = nenhuma).
CREATE TABLE IF NOT EXISTS visitas (dia TEXT NOT NULL, celular INTEGER NOT NULL, intervalo INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (dia, celular, intervalo)) WITHOUT ROWID;
