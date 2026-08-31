/* eslint-disable no-empty, @typescript-eslint/no-unused-vars, @typescript-eslint/no-explicit-any */
import fs from "node:fs";
import path from "node:path";

export interface NovelStorageProvider {
  read(key: string): Promise<string | null>;
  readBuffer(key: string): Promise<Buffer | null>;
  write(key: string, content: string | Buffer, contentType?: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
}

export class LocalNovelStorageProvider implements NovelStorageProvider {
  private baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = baseDir || process.env.NOVEL_LOCAL_STORAGE_PATH || path.resolve(".local-storage/novels");
  }

  private getSafeFilePath(key: string): string {
    const baseResolved = path.resolve(this.baseDir);
    const targetResolved = path.resolve(baseResolved, key);
    
    const relative = path.relative(baseResolved, targetResolved);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error(`Security Exception: Path traversal attempt blocked for key '${key}'`);
    }

    // Traverse directory structure component by component from baseResolved to targetResolved
    // checking for symlinks for any component that exists.
    let current = baseResolved;
    if (fs.existsSync(current)) {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink()) {
        throw new Error(`Security Exception: Symlink detected at base directory '${current}'`);
      }
    }

    const parts = relative.split(path.sep);
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part) continue;
      current = path.join(current, part);
      if (fs.existsSync(current)) {
        const stat = fs.lstatSync(current);
        if (stat.isSymbolicLink()) {
          throw new Error(`Security Exception: Symlink detected in path component '${current}'`);
        }
      }
    }

    return targetResolved;
  }

  private ensureDir(filePath: string): void {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const baseResolved = path.resolve(this.baseDir);
    const dirResolved = path.resolve(dir);
    const relative = path.relative(baseResolved, dirResolved);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error(`Security Exception: Created directory resolved outside base for path '${filePath}'`);
    }
  }

  private renameCommitPointWithRetry(tempPath: string, filePath: string): void {
    // On Windows, the read-only local data server can briefly keep index/manifest
    // open while a browser request is streaming it. Retry the atomic replacement
    // instead of surfacing a transient EPERM to the Publisher.
    const maxAttempts = process.platform === "win32" ? 8 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        fs.renameSync(tempPath, filePath);
        return;
      } catch (error: any) {
        const retryable = error?.code === "EPERM" || error?.code === "EACCES" || error?.code === "EBUSY";
        if (!retryable || attempt === maxAttempts) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * attempt);
      }
    }
  }

  async read(key: string): Promise<string | null> {
    const filePath = this.getSafeFilePath(key);
    try {
      if (!fs.existsSync(filePath)) return null;
      return fs.readFileSync(filePath, "utf-8");
    } catch (err: any) {
      if (err.message.includes("Security Exception")) throw err;
      return null;
    }
  }

  async readBuffer(key: string): Promise<Buffer | null> {
    const filePath = this.getSafeFilePath(key);
    try {
      if (!fs.existsSync(filePath)) return null;
      return fs.readFileSync(filePath);
    } catch (err: any) {
      if (err.message.includes("Security Exception")) throw err;
      return null;
    }
  }

  async write(key: string, content: string | Buffer, contentType?: string): Promise<void> {
    const filePath = this.getSafeFilePath(key);
    this.ensureDir(filePath);

    const isCommitPoint = key.endsWith("manifest.json") || key === "index.json";
    if (isCommitPoint) {
      const dir = path.dirname(filePath);
      const tempFileName = `${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).substring(2, 8)}.tmp`;
      const tempPath = path.join(dir, tempFileName);

      try {
        const fd = fs.openSync(tempPath, "w");
        const buffer = typeof content === "string" ? Buffer.from(content, "utf-8") : content;
        fs.writeSync(fd, buffer, 0, buffer.length);
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        this.renameCommitPointWithRetry(tempPath, filePath);
      } catch (err) {
        if (fs.existsSync(tempPath)) {
          try { fs.unlinkSync(tempPath); } catch {}
        }
        throw err;
      }
    } else {
      if (typeof content === "string") {
        fs.writeFileSync(filePath, content, "utf-8");
      } else {
        fs.writeFileSync(filePath, content);
      }
    }
  }

  async exists(key: string): Promise<boolean> {
    const filePath = this.getSafeFilePath(key);
    return fs.existsSync(filePath);
  }

  async delete(key: string): Promise<void> {
    const filePath = this.getSafeFilePath(key);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }

  async list(prefix: string): Promise<string[]> {
    const rootDir = this.getSafeFilePath(prefix);
    if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
      return [];
    }

    const files: string[] = [];
    const walk = (dir: string) => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(fullPath);
        } else if (entry.isFile()) {
          const relative = path.relative(path.resolve(this.baseDir), fullPath).replace(/\\/g, "/");
          files.push(relative);
        }
      }
    };
    walk(rootDir);
    return files;
  }
}
