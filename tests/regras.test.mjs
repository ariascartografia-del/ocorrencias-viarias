/*
 * Testes das regras do Firestore (firestore.rules) no emulador local.
 * Não acessa o Firestore de produção.
 *
 *   cd tests && npm install && npm test
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { test, before, after, beforeEach } from 'node:test';
import {
  initializeTestEnvironment, assertSucceeds, assertFails,
} from '@firebase/rules-unit-testing';
import {
  doc, getDoc, getDocs, collection, setDoc, updateDoc, deleteDoc,
  writeBatch, serverTimestamp, deleteField,
} from 'firebase/firestore';

let env;
const EQUIPE_UID = 'func1';
const SEGREDO = 'segredo-de-teste';
const selo = (id, fotos) => createHash('sha256').update(`${id}|${fotos.join('|')}|${SEGREDO}`).digest('hex');
const FOTO = 'https://ocorrencias.ariascartografia.com.br/fotos/2026-12/a.jpg';

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-ocorrencias',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') },
  });
});
after(() => env.cleanup());

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'equipe', EQUIPE_UID), { nome: 'Funcionário' });
    await setDoc(doc(db, 'config', 'selo'), { segredo: SEGREDO });
    await setDoc(doc(db, 'ocorrencias', 'existente'), { ...ocorrencia(), createdAt: new Date(), updatedAt: new Date() });
    await setDoc(doc(db, 'denunciantes', 'existente'), { nome: 'Maria', telefone: '1899', email: 'm@x.com' });
  });
});

const publico  = () => env.unauthenticatedContext().firestore();
const equipe   = () => env.authenticatedContext(EQUIPE_UID).firestore();
const intruso  = () => env.authenticatedContext('qualquer').firestore(); // logado, mas fora de equipe/

function ocorrencia(extra = {}) {
  return {
    protocolo: '2026-12345', tipo: 'buraco', status: 'pendente',
    lat: -22.12, lng: -51.38, endereco: 'Rua X, Centro', gravidade: 'media',
    dimensao: 'pequeno', tipoVia: 'pista', fluxo: 'alto', desc: 'Buraco grande',
    anonimo: false, fotos: [FOTO],
    reparoAnterior: false, protocoloAnterior: '', empresa: '', data: '15/10/2026',
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
    ...extra,
  };
}

/* Envio igual ao do site: denúncia na fila + dados pessoais no mesmo batch */
function envio(db, id, oc, den) {
  const b = writeBatch(db);
  b.set(doc(db, 'fila', id), { selo: selo(id, oc.fotos), ...oc });
  if (den) b.set(doc(db, 'denunciantes', id), { createdAt: serverTimestamp(), ...den });
  return b.commit();
}

/* ── Leitura ── */
test('público lê ocorrências', async () => {
  await assertSucceeds(getDocs(collection(publico(), 'ocorrencias')));
});
test('público NÃO lê denunciantes nem notas', async () => {
  await assertFails(getDoc(doc(publico(), 'denunciantes', 'existente')));
  await assertFails(getDocs(collection(publico(), 'denunciantes')));
  await assertFails(getDocs(collection(publico(), 'notasEquipe')));
});
test('usuário logado fora da equipe NÃO lê denunciantes', async () => {
  await assertFails(getDoc(doc(intruso(), 'denunciantes', 'existente')));
});
test('equipe lê denunciantes', async () => {
  await assertSucceeds(getDoc(doc(equipe(), 'denunciantes', 'existente')));
});
test('cada um só lê o próprio documento em equipe/', async () => {
  await assertSucceeds(getDoc(doc(equipe(), 'equipe', EQUIPE_UID)));
  await assertSucceeds(getDoc(doc(intruso(), 'equipe', 'qualquer')));
  await assertFails(getDoc(doc(intruso(), 'equipe', EQUIPE_UID)));
  await assertFails(getDocs(collection(publico(), 'equipe')));
});
test('ninguém se cadastra em equipe/ pelo site', async () => {
  await assertFails(setDoc(doc(intruso(), 'equipe', 'qualquer'), { nome: 'eu' }));
});

/* ── Criação pública ── */
test('público cria ocorrência com dados pessoais no mesmo batch', async () => {
  await assertSucceeds(envio(publico(), 'nova1', ocorrencia(), { nome: 'João', telefone: '18 9', email: 'j@x.com' }));
});
test('público cria ocorrência anônima sem dados pessoais', async () => {
  await assertSucceeds(envio(publico(), 'nova2', ocorrencia({ anonimo: true })));
});
test('denúncia anônima NÃO pode gravar dados pessoais', async () => {
  await assertFails(envio(publico(), 'nova3', ocorrencia({ anonimo: true }), { nome: 'João' }));
});
test('NÃO aceita dados pessoais (ou CPF) dentro da ocorrência pública', async () => {
  await assertFails(envio(publico(), 'n4', ocorrencia({ denunciante: 'João' })));
  await assertFails(envio(publico(), 'n5', ocorrencia({ cpf: '123' })));
  await assertFails(envio(publico(), 'n6', ocorrencia(), { nome: 'João', cpf: '123' }));
});
test('NÃO cria denunciante solto ou para ocorrência já existente', async () => {
  await assertFails(setDoc(doc(publico(), 'denunciantes', 'solto'), { nome: 'x', createdAt: serverTimestamp() }));
  await assertFails(setDoc(doc(publico(), 'denunciantes', 'existente'), { nome: 'x', createdAt: serverTimestamp() }));
});
test('validação de campos da ocorrência', async () => {
  const db = publico();
  await assertFails(envio(db, 'v1', ocorrencia({ status: 'resolvido' })));
  await assertFails(envio(db, 'v2', ocorrencia({ tipo: 'outro' })));
  await assertFails(envio(db, 'v3', ocorrencia({ fotos: [] })));
  await assertFails(envio(db, 'v6', ocorrencia({ empresa: 'Construtora' })));
  await assertFails(envio(db, 'v7', ocorrencia({ desc: 'x'.repeat(2001) })));
  await assertFails(envio(db, 'v8', ocorrencia({ lat: 'abc' })));
  await assertFails(envio(db, 'v9', ocorrencia({ createdAt: new Date(2020, 0, 1) })));
  await assertFails(envio(db, 'v10', ocorrencia({ fotoResolucao: 'https://i.ibb.co/a.jpg' })));
});

/* ── Selo do servidor ── */
test('público só cria com o selo certo para o id e as fotos', async () => {
  const db = publico();
  await assertSucceeds(envio(db, 's0', ocorrencia({ fotos: [FOTO, FOTO + '2', FOTO + '3'] })));
  await assertFails(setDoc(doc(db, 'fila', 's1'), ocorrencia()));                               // sem selo
  await assertFails(envio(db, 's2', ocorrencia({ selo: 'a'.repeat(64) })));                            // inventado
  await assertFails(envio(db, 's3', ocorrencia({ selo: selo('s0', [FOTO]) })));                        // de outra denúncia
  await assertFails(envio(db, 's4', ocorrencia({ fotos: ['https://evil.com/x.jpg'], selo: selo('s4', [FOTO]) }))); // fotos trocadas
  await assertFails(envio(db, 's5', ocorrencia({ fotos: [1], selo: selo('s5', [FOTO]) })));
});
test('ninguém lê nem grava o segredo do selo', async () => {
  for (const db of [publico(), intruso(), equipe()]) {
    await assertFails(getDoc(doc(db, 'config', 'selo')));
    await assertFails(setDoc(doc(db, 'config', 'selo'), { segredo: 'x' }));
  }
});

/* ── Aprovação ── */
test('público NÃO publica direto em ocorrencias, nem com selo válido', async () => {
  for (const db of [publico(), intruso()])
    await assertFails(setDoc(doc(db, 'ocorrencias', 'd1'), { selo: selo('d1', [FOTO]), ...ocorrencia() }));
});
test('só a equipe lê, altera ou apaga a fila', async () => {
  await assertSucceeds(envio(publico(), 'f1', ocorrencia()));
  for (const db of [publico(), intruso()]) {
    await assertFails(getDoc(doc(db, 'fila', 'f1')));
    await assertFails(getDocs(collection(db, 'fila')));
    await assertFails(updateDoc(doc(db, 'fila', 'f1'), { desc: 'x' }));
    await assertFails(deleteDoc(doc(db, 'fila', 'f1')));
  }
  await assertSucceeds(getDocs(collection(equipe(), 'fila')));
});
test('público NÃO reenvia denúncia que está na fila nem uma já aprovada', async () => {
  await assertSucceeds(envio(publico(), 'f2', ocorrencia()));
  await assertFails(envio(publico(), 'f2', ocorrencia({ desc: 'outra' })));
  await assertFails(envio(publico(), 'existente', ocorrencia()));
});
test('equipe aprova: passa da fila para ocorrencias, e o público lê', async () => {
  await assertSucceeds(envio(publico(), 'f3', ocorrencia(), { nome: 'João' }));
  const db = equipe();
  const { selo: _, ...dados } = (await getDoc(doc(db, 'fila', 'f3'))).data();
  const b = writeBatch(db);
  b.set(doc(db, 'ocorrencias', 'f3'), { ...dados, updatedAt: serverTimestamp() });
  b.delete(doc(db, 'fila', 'f3'));
  await assertSucceeds(b.commit());
  await assertSucceeds(getDoc(doc(publico(), 'ocorrencias', 'f3')));
  await assertFails(getDoc(doc(publico(), 'denunciantes', 'f3')));
});

/* ── Alterações ── */
test('público e intruso NÃO editam nem excluem', async () => {
  for (const db of [publico(), intruso()]) {
    await assertFails(updateDoc(doc(db, 'ocorrencias', 'existente'), { status: 'resolvido' }));
    await assertFails(deleteDoc(doc(db, 'ocorrencias', 'existente')));
    await assertFails(deleteDoc(doc(db, 'denunciantes', 'existente')));
  }
});
test('equipe edita status, notas, resolução e exclui', async () => {
  const db = equipe();
  await assertSucceeds(updateDoc(doc(db, 'ocorrencias', 'existente'), {
    status: 'resolvido', fotoResolucao: 'https://i.ibb.co/r.jpg', observacao: deleteField(),
  }));
  await assertSucceeds(setDoc(doc(db, 'notasEquipe', 'existente'), { observacao: 'ok' }, { merge: true }));
  const b = writeBatch(db);
  ['ocorrencias', 'denunciantes', 'notasEquipe'].forEach(c => b.delete(doc(db, c, 'existente')));
  await assertSucceeds(b.commit());
});
