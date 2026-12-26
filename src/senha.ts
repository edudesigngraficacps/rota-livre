// Senhas com PBKDF2 e sal próprio. O texto original nunca é guardado.
const ITERACOES = 100_000; // máximo aceito pelo Workers

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

async function derivar(senha: string, sal: Uint8Array): Promise<Uint8Array> {
  const chave = await crypto.subtle.importKey("raw", new TextEncoder().encode(senha), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: sal, iterations: ITERACOES }, chave, 256));
}

export async function criarSenha(senha: string): Promise<string> {
  const sal = crypto.getRandomValues(new Uint8Array(16));
  return `${hex(sal)}:${hex(await derivar(senha, sal))}`;
}

export async function conferirSenha(senha: string, guardada: string): Promise<boolean> {
  const [sal, esperado] = guardada.split(":").map((h) => Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16)));
  const obtido = await derivar(senha, sal);
  let diferenca = 0;
  for (let i = 0; i < obtido.length; i++) diferenca |= obtido[i] ^ esperado[i];
  return diferenca === 0;
}
