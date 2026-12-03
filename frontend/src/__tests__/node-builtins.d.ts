declare module "node:fs" {
  export function readdirSync(path: string): string[];
  export function readFileSync(path: string, encoding: "utf8"): string;
  export function statSync(path: string): { isDirectory(): boolean };
}

declare module "node:path" {
  const pathApi: {
    resolve: (...paths: string[]) => string;
    dirname: (path: string) => string;
    join: (...paths: string[]) => string;
    relative: (from: string, to: string) => string;
  };
  export default pathApi;
}

declare module "node:url" {
  export function fileURLToPath(url: string | URL): string;
}
