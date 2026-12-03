// 资产与数据加载：manifest + 男性 5 个图层 + 3 个数据文件。
// fetch 与 baseURI 作为参数注入，默认取全局，便于在 Node 中测试。

export class LoadError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'LoadError';
  }
}

const LAYERS = ['base', 'skin', 'flesh', 'skeleton', 'organs'];

/**
 * @param {{assetBase: string, dataBase: string, gender?: 'male'|'female', fetchFn?: Function, baseURI?: string}} opts
 */
export async function loadAll({ assetBase, dataBase, gender = 'male', fetchFn, baseURI }) {
  const doFetch = fetchFn ?? ((...a) => globalThis.fetch(...a));
  const base = baseURI ?? globalThis.document?.baseURI ?? 'http://localhost/';

  async function getJson(rel) {
    const url = new URL(rel, base).href;
    let res;
    try {
      res = await doFetch(url);
    } catch (err) {
      throw new LoadError(`Network error for ${url}`, { cause: err });
    }
    if (!res.ok) throw new LoadError(`HTTP ${res.status} for ${url}`);
    try {
      return await res.json();
    } catch (err) {
      throw new LoadError(`Invalid JSON in ${url}`, { cause: err });
    }
  }

  const manifest = await getJson(`${assetBase}manifest.json`);
  const entries = manifest?.assets?.[gender];
  if (!entries) throw new LoadError(`manifest has no assets for "${gender}"`);

  const layerPaths = LAYERS.map((name) => {
    const p = entries[name]?.path;
    if (typeof p !== 'string') throw new LoadError(`manifest is missing ${gender}/${name}`);
    return `${assetBase}${p}`;
  });

  const [layers, jobs, reviews, names] = await Promise.all([
    Promise.all(layerPaths.map(getJson)),
    getJson(`${dataBase}jobs.json`),
    getJson(`${dataBase}reviews.json`),
    getJson(`${dataBase}part-names.json`),
  ]);

  const out = { manifest, jobs, reviews, names };
  LAYERS.forEach((name, i) => { out[name] = layers[i]; });
  return out;
}
