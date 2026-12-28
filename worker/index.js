/*
 * Programa do site no Cloudflare. O HTML e os ícones são arquivos estáticos;
 * só chegam aqui os endereços que não são arquivo:
 *
 *   GET  /api/ocorrencias   lista pública, com cópia guardada para poupar o Firestore
 *   POST /api/envio         recebe as fotos, aplica os limites e devolve o selo
 *   POST /api/apagar-fotos  só a equipe
 *   POST /api/avaliar-fotos só a equipe: a IA do Cloudflare diz se a foto mostra uma via
 *   POST /api/visita        soma um visitante, sem identificar ninguém
 *   GET  /api/visitas       só a equipe: visitantes de hoje, de 7 e de 30 dias
 *   GET  /fotos/...         fotos guardadas no R2
 *
 * Selo: sha256(id | fotos | SEGREDO_SELO). As regras do Firestore refazem a conta com o
 * segredo guardado em config/selo e recusam denúncia que não passou por aqui.
 */
const LIMITES = { ipHora: 12, ipDia: 40, totalDia: 400 };
const FOTO_MAX = 3 * 1024 * 1024;
const VALIDADE = 60_000;          // idade máxima da lista pública, em ms
const SOBREPOSICAO = 120_000;     // relê os últimos 2 min para não perder gravações simultâneas
const DIA = 86_400_000;           // lê tudo uma vez por dia, para pegar mudança feita direto no console
const LISTA = 'cache/ocorrencias.json';
/* Só o que o site mostra. Dados pessoais de registros antigos nunca saem por aqui */
const CAMPOS = ['protocolo', 'tipo', 'status', 'lat', 'lng', 'endereco', 'gravidade', 'dimensao',
  'tipoVia', 'fluxo', 'desc', 'anonimo', 'fotos', 'reparoAnterior', 'protocoloAnterior', 'empresa',
  'data', 'dataResolucao', 'fotoResolucao', 'avaliacao', 'createdAt', 'updatedAt'];

/* A pergunta é se aparece uma via, e não se há buraco: em muita denúncia boa o defeito mal se vê */
const MODELO = '@cf/google/gemma-4-26b-a4b-it';
const PERGUNTA = `Esta foto foi enviada a um site de denúncias de problemas no pavimento (buraco, afundamento, elevação) de ruas e calçadas.
Diga se a foto mostra uma via: rua, asfalto, estrada, calçada, ciclovia ou acostamento, mesmo de longe, de perto, escura, tremida ou em captura de tela de mapa. Não é preciso ver o buraco.
Responda só com JSON: {"via": true ou false, "motivo": "até 6 palavras em português dizendo o que a foto mostra"}`;

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    try {
      if (url.pathname.startsWith('/fotos/')) return await foto(req, env, ctx, url);
      if (url.pathname === '/api/ocorrencias' && req.method === 'GET') return await listar(req, env);
      if (url.pathname === '/api/envio' && req.method === 'POST') return await receber(req, env, url);
      if (url.pathname === '/api/apagar-fotos' && req.method === 'POST') return await apagar(req, env, url);
      if (url.pathname === '/api/avaliar-fotos' && req.method === 'POST') return await avaliar(req, env, url);
      if (url.pathname === '/api/visita' && req.method === 'POST') return await contarVisita(req, env, url);
      if (url.pathname === '/api/visitas' && req.method === 'GET') return await visitas(req, env);
      return erro(404, 'Não encontrado.');
    } catch (e) {
      console.error(url.pathname, e.stack || e);
      return erro(500, 'Falha no servidor. Tente de novo.');
    }
  },
};

const json = (dados, status = 200, extra = {}) => new Response(JSON.stringify(dados), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', ...extra },
});
const erro = (status, msg) => json({ erro: msg }, status);
async function sha256(texto) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}

/* ── Fotos ── */
async function foto(req, env, ctx, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return erro(405, 'Método não aceito.');
  const cache = caches.default;
  const chave = env.SITE + url.pathname;
  const guardada = await cache.match(chave);
  if (guardada) return guardada;
  const obj = await env.FOTOS.get(url.pathname.slice(1));
  if (!obj) return erro(404, 'Foto não encontrada.');
  /* Um dia: uma foto excluída some logo também das cópias do Cloudflare */
  const r = new Response(obj.body, { headers: {
    'Content-Type': 'image/jpeg', 'Content-Length': obj.size, ETag: obj.httpEtag,
    'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff',
  } });
  if (req.method === 'GET') ctx.waitUntil(cache.put(chave, r.clone()));
  return r;
}

const mesmaOrigem = (req, url) => req.headers.get('Origin') === url.origin;

/* O próprio Firestore confere o token: as regras só deixam cada um ler o seu registro em equipe/ */
async function ehEquipe(req, env) {
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
  if (!token) return false;
  let uid;
  try { uid = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).user_id; } catch { return false; }
  if (!/^[A-Za-z0-9]{1,128}$/.test(uid || '')) return false;
  const r = await fetch(`${env.FIRESTORE}/equipe/${uid}`, { headers: { Authorization: `Bearer ${token}` } });
  return r.ok;
}

/* Conta os envios. Do endereço de internet fica só um resumo com sal, por até 2 dias */
async function passouDoLimite(req, env) {
  const agora = new Date().toISOString();
  const dia = agora.slice(0, 10), hora = agora.slice(0, 13);
  let ip = req.headers.get('CF-Connecting-IP') || 'local';
  if (ip.includes(':')) ip = ip.split(':').slice(0, 4).join(':');   // IPv6: a rede da casa, não o aparelho
  const quem = (await sha256(`${dia}|${ip}|${env.SEGREDO_SELO}`)).slice(0, 32);
  const somar = env.USO.prepare('INSERT INTO uso (chave, dia, n) VALUES (?1, ?2, 1) ON CONFLICT (chave) DO UPDATE SET n = n + 1 RETURNING n');
  const [h, d, t] = (await env.USO.batch([
    somar.bind(`${hora}|${quem}`, dia),
    somar.bind(`${dia}|${quem}`, dia),
    somar.bind(`${dia}|total`, dia),
    env.USO.prepare("DELETE FROM uso WHERE dia < date('now', '-1 day')"),
  ])).map(r => r.results?.[0]?.n);
  if (h > LIMITES.ipHora || d > LIMITES.ipDia) return 'Muitos envios seguidos desta conexão. Tente de novo mais tarde.';
  if (t > LIMITES.totalDia) return 'O site recebeu denúncias demais hoje. Tente de novo amanhã.';
  return '';
}

async function receber(req, env, url) {
  if (!mesmaOrigem(req, url)) return erro(403, 'Envio recusado.');
  if (!env.SEGREDO_SELO) return erro(503, 'Envio ainda não configurado.');
  if (Number(req.headers.get('Content-Length') || 0) > 3 * FOTO_MAX + 10_000) return erro(413, 'Fotos grandes demais.');
  if (!await ehEquipe(req, env)) {
    const motivo = await passouDoLimite(req, env);
    if (motivo) return erro(429, motivo);
  }
  const form = await req.formData();
  const id = String(form.get('id') || '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return erro(400, 'Envio inválido.');
  const arquivos = form.getAll('foto');
  if (arquivos.length < 1 || arquivos.length > 3) return erro(400, 'Envie de 1 a 3 fotos.');
  const partes = [];
  for (const a of arquivos) {
    if (typeof a === 'string' || a.size > FOTO_MAX) return erro(413, 'Foto grande demais.');
    const b = await a.arrayBuffer();
    const v = new Uint8Array(b, 0, Math.min(3, b.byteLength));
    if (v[0] !== 0xFF || v[1] !== 0xD8 || v[2] !== 0xFF) return erro(415, 'Formato de foto não aceito.');
    partes.push(b);
  }
  const fotos = await Promise.all(partes.map(async b => {
    const chave = `fotos/${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}.jpg`;
    await env.FOTOS.put(chave, b, { httpMetadata: { contentType: 'image/jpeg' }, customMetadata: { ocorrencia: id } });
    return `${env.SITE}/${chave}`;
  }));
  return json({ fotos, selo: await sha256(`${id}|${fotos.join('|')}|${env.SEGREDO_SELO}`) });
}

/* Endereços recebidos da página → chaves do R2, só de fotos deste site */
const chavesDasFotos = (env, fotos, max) => (Array.isArray(fotos) ? fotos : []).slice(0, max)
  .filter(f => typeof f === 'string' && f.startsWith(`${env.SITE}/fotos/`))
  .map(f => f.slice(env.SITE.length + 1));

async function apagar(req, env, url) {
  if (!mesmaOrigem(req, url) || !await ehEquipe(req, env)) return erro(403, 'Só a equipe pode apagar fotos.');
  const chaves = chavesDasFotos(env, (await req.json()).fotos, 10);
  if (chaves.length) await env.FOTOS.delete(chaves);
  await Promise.all(chaves.map(c => caches.default.delete(`${env.SITE}/${c}`)));
  return json({ apagadas: chaves.length });
}

/* ── Visitantes ──
   A página informa só a data da visita anterior daquele navegador. Guardamos quantos vieram
   em cada dia por intervalo desde a visita anterior (31 = primeira vez ou mais de 30 dias).
   Assim cada aparelho conta uma vez por período sem ter código: numa janela de dias, vale
   só a visita cuja anterior caiu antes do começo da janela. */
const SEM_ANTERIOR = 31;
const ROBO = /bot|crawl|spider|slurp|preview|headless|lighthouse|facebookexternalhit/i;
const CELULAR = /Mobi|Android|iPhone|iPad/i;
const hojeBrasilia = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);

async function contarVisita(req, env, url) {
  if (!mesmaOrigem(req, url)) return erro(403, 'Envio recusado.');
  const dia = hojeBrasilia(), navegador = req.headers.get('User-Agent') || '';
  const { ultima } = await req.json().catch(() => ({})) || {};
  let intervalo = Math.round((Date.parse(dia) - Date.parse(ultima)) / DIA);
  if (!(intervalo >= 0 && intervalo < SEM_ANTERIOR)) intervalo = SEM_ANTERIOR;
  /* Endereços de prévia usam o mesmo banco e não contam */
  if (intervalo && navegador && !url.hostname.endsWith('.workers.dev') && !ROBO.test(navegador)) {
    await env.USO.prepare('INSERT INTO visitas (dia, celular, intervalo, n) VALUES (?1, ?2, ?3, 1) ON CONFLICT DO UPDATE SET n = n + 1')
      .bind(dia, CELULAR.test(navegador) ? 1 : 0, intervalo).run();
  }
  return json({ dia });
}

async function visitas(req, env) {
  if (!await ehEquipe(req, env)) return erro(403, 'Só a equipe pode ver os visitantes.');
  const hoje = hojeBrasilia();
  const [{ results }, { results: [{ desde }] }] = await env.USO.batch([
    env.USO.prepare("SELECT dia, celular, intervalo, n FROM visitas WHERE dia > date(?1, '-30 days')").bind(hoje),
    env.USO.prepare('SELECT min(dia) AS desde FROM visitas'),
  ]);
  const periodos = [1, 7, 30].map(dias => {
    const total = [0, 0];
    for (const v of results) {
      const posicao = dias - 1 - (Date.parse(hoje) - Date.parse(v.dia)) / DIA;   // 0 = primeiro dia da janela
      if (posicao >= 0 && v.intervalo > posicao) total[v.celular] += v.n;
    }
    return { dias, celular: total[1], computador: total[0] };
  });
  return json({ desde, periodos });
}

/* ── Avaliação por IA ── só orienta a equipe; não aprova nem recusa.
   Se a IA falhar ou a cota grátis do dia acabar, dá erro e a denúncia fica sem etiqueta */
async function avaliar(req, env, url) {
  if (!mesmaOrigem(req, url) || !await ehEquipe(req, env)) return erro(403, 'Só a equipe pode avaliar fotos.');
  const chaves = chavesDasFotos(env, (await req.json()).fotos, 3);
  if (!chaves.length) return erro(400, 'Nenhuma foto para avaliar.');
  return json({ fotos: await Promise.all(chaves.map(c => avaliarFoto(env, c))) });
}
async function avaliarFoto(env, chave) {
  const obj = await env.FOTOS.get(chave);
  if (!obj) throw new Error('foto não encontrada: ' + chave);
  const imagem = 'data:image/jpeg;base64,' + new Uint8Array(await obj.arrayBuffer()).toBase64();
  const r = await env.IA.run(MODELO, {
    messages: [{ role: 'user', content: [{ type: 'text', text: PERGUNTA }, { type: 'image_url', image_url: { url: imagem } }] }],
    max_completion_tokens: 300, temperature: 0, chat_template_kwargs: { enable_thinking: false },
  });
  const texto = r.choices?.[0]?.message?.content || '';
  const { via, motivo } = JSON.parse(texto.match(/\{[\s\S]*\}/)?.[0] || '{}');
  if (typeof via !== 'boolean') throw new Error('resposta da IA fora do formato: ' + texto.slice(0, 200));
  return { via, motivo: String(motivo || '').slice(0, 80) };
}

/* ── Lista pública ──
   A cópia fica no R2. Vencida, só o que mudou é lido do Firestore, mais uma contagem;
   se a contagem não bater (houve exclusão), a lista é lida inteira. */
async function listar(req, env) {
  const obj = await env.FOTOS.get(LISTA);
  let copia = obj ? await obj.json() : null;
  if (!copia || Date.now() - copia.lida > VALIDADE) {
    try {
      copia = await renovar(env, copia);
      await env.FOTOS.put(LISTA, JSON.stringify(copia));
    } catch (e) {
      console.error('lista:', e.stack || e);
      if (!copia) return erro(503, 'Lista indisponível.');
    }
  }
  const corpo = JSON.stringify(copia.itens);
  const etag = `"${(await sha256(corpo)).slice(0, 24)}"`;
  const extra = { ETag: etag, 'Cache-Control': 'no-cache' };
  /* O Cloudflare enfraquece o ETag (W/) quando comprime a resposta */
  if ((req.headers.get('If-None-Match') || '').replace(/^W\//, '') === etag) return new Response(null, { status: 304, headers: extra });
  return new Response(corpo, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff', ...extra } });
}

async function consultar(env, metodo, corpo) {
  const r = await fetch(`${env.FIRESTORE}:${metodo}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
  if (!r.ok) throw new Error(`Firestore ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}
const DE = [{ collectionId: 'ocorrencias' }];
async function ler(env, desde) {
  const q = { from: DE, select: { fields: CAMPOS.map(fieldPath => ({ fieldPath })) } };
  if (desde) q.where = { fieldFilter: { field: { fieldPath: 'updatedAt' }, op: 'GREATER_THAN', value: { timestampValue: new Date(desde).toISOString() } } };
  return (await consultar(env, 'runQuery', { structuredQuery: q })).filter(x => x.document).map(x => traduzir(x.document));
}
async function renovar(env, copia) {
  const lida = Date.now();
  if (copia && lida - copia.inteira < DIA) {
    const [novos, conta] = await Promise.all([
      ler(env, copia.lida - SOBREPOSICAO),
      consultar(env, 'runAggregationQuery', { structuredAggregationQuery: { aggregations: [{ alias: 'n', count: {} }], structuredQuery: { from: DE } } }),
    ]);
    const mapa = new Map(copia.itens.map(o => [o._docId, o]));
    novos.forEach(o => mapa.set(o._docId, o));
    if (mapa.size === Number(conta[0].result.aggregateFields.n.integerValue)) return { lida, inteira: copia.inteira, itens: ordenar([...mapa.values()]) };
  }
  return { lida, inteira: lida, itens: ordenar(await ler(env)) };
}
const ordenar = itens => itens.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')) || a._docId.localeCompare(b._docId));

function traduzir(d) {
  const o = { _docId: d.name.split('/').pop() };
  for (const [k, v] of Object.entries(d.fields || {})) o[k] = valor(v);
  return o;
}
function valor(v) {
  if ('integerValue' in v) return Number(v.integerValue);
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(valor);
  return Object.values(v)[0];
}
