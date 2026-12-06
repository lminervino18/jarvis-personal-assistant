declare module "saxen" {
  type Decode = (text: string) => string;

  export class Parser {
    ns(namespaces: Record<string, string>): void;
    on(event: "openTag", listener: (name: string, attributes: () => Record<string, string>, decode: Decode) => void): void;
    on(event: "closeTag" | "cdata", listener: (text: string) => void): void;
    on(event: "text", listener: (text: string, decode: Decode) => void): void;
    parse(xml: string): void;
  }
}
