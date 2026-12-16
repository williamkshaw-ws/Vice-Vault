// A small in-memory stand-in for the parts of the Firestore Admin API that server.ts
// uses, so tests can run the server in its Firestore (production) mode.

export const DELETE_FIELD = Object.freeze({ __fakeFieldValue: "delete" });

type Data = Record<string, any>;

const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

function applyWrite(existing: Data | undefined, data: Data, merge: boolean): Data {
  const out: Data = merge && existing ? { ...existing } : {};
  for (const [k, v] of Object.entries(data)) {
    if (v === DELETE_FIELD) delete out[k];
    else if (v !== undefined) out[k] = clone(v);
  }
  return out;
}

export class FakeFirestore {
  docs = new Map<string, Data>();
  /** Set to make every write reject, to test error handling. */
  failWrites = false;

  settings() {}

  collection(name: string) {
    return new FakeCollection(this, name);
  }

  batch() {
    const ops: Array<() => Promise<unknown>> = [];
    const batch = {
      set: (ref: FakeDocRef, data: Data, opts?: { merge?: boolean }) => {
        ops.push(() => ref.set(data, opts));
        return batch;
      },
      delete: (ref: FakeDocRef) => {
        ops.push(() => ref.delete());
        return batch;
      },
      commit: async () => {
        for (const op of ops) await op();
      },
    };
    return batch;
  }

  async getAll(...refs: FakeDocRef[]) {
    return Promise.all(refs.map(r => r.get()));
  }

  /** Test helper: the data stored at a path like "catalog/abc". */
  read(path: string): Data | undefined {
    return clone(this.docs.get(path));
  }

  checkWrite() {
    if (this.failWrites) throw new Error("fake Firestore write failure");
  }
}

class FakeSnapshot {
  constructor(public ref: FakeDocRef, private value: Data | undefined) {}
  get id() {
    return this.ref.id;
  }
  get exists() {
    return this.value !== undefined;
  }
  data() {
    return clone(this.value);
  }
}

class FakeDocRef {
  constructor(private db: FakeFirestore, public path: string) {}
  get id() {
    return this.path.split("/").pop()!;
  }
  collection(name: string) {
    return new FakeCollection(this.db, `${this.path}/${name}`);
  }
  async get() {
    return new FakeSnapshot(this, this.db.docs.get(this.path));
  }
  async set(data: Data, opts?: { merge?: boolean }) {
    this.db.checkWrite();
    this.db.docs.set(this.path, applyWrite(this.db.docs.get(this.path), data, !!opts?.merge));
  }
  async update(data: Data) {
    this.db.checkWrite();
    const existing = this.db.docs.get(this.path);
    if (!existing) throw new Error(`No document to update: ${this.path}`);
    this.db.docs.set(this.path, applyWrite(existing, data, true));
  }
  async delete() {
    this.db.checkWrite();
    this.db.docs.delete(this.path);
  }
  async listCollections() {
    const prefix = `${this.path}/`;
    const names = new Set<string>();
    for (const key of this.db.docs.keys()) {
      if (key.startsWith(prefix)) names.add(key.slice(prefix.length).split("/")[0]);
    }
    return [...names].map(n => this.collection(n));
  }
}

class FakeCollection {
  constructor(
    private db: FakeFirestore,
    private path: string,
    private filters: Array<[string, unknown]> = []
  ) {}
  doc(id: string) {
    return new FakeDocRef(this.db, `${this.path}/${id}`);
  }
  where(field: string, op: string, value: unknown) {
    if (op !== "==") throw new Error(`fake Firestore only supports ==, got ${op}`);
    return new FakeCollection(this.db, this.path, [...this.filters, [field, value]]);
  }
  select() {
    return this;
  }
  async get() {
    const depth = this.path.split("/").length + 1;
    const docs: FakeSnapshot[] = [];
    for (const [key, value] of this.db.docs) {
      if (!key.startsWith(`${this.path}/`) || key.split("/").length !== depth) continue;
      if (this.filters.some(([f, v]) => value[f] !== v)) continue;
      docs.push(new FakeSnapshot(new FakeDocRef(this.db, key), value));
    }
    return {
      docs,
      empty: docs.length === 0,
      size: docs.length,
      forEach: (fn: (d: FakeSnapshot) => void) => docs.forEach(fn),
    };
  }
}
