import { describe, it, expect } from "vitest";
import { ComposeDocument } from "../common/compose-document";
import { dockerPortString, parseDockerPort } from "../common/util-common";
import { socketIOTarget } from "../common/base-path";

describe("variable substitution", () => {
    const yaml = `services:
  web:
    image: nginx:\${TAG:-1.27}
    ports:
      - published: \${PORT:-8080}
        target: 80
    volumes:
      - type: bind
        source: \${DATA:-./data}
        target: /data
`;

    it("applies defaults when the stack has no .env", () => {
        const data = new ComposeDocument(yaml).composeData.envsubstData;
        expect(data.services.web.image).toBe("nginx:1.27");
    });

    it("substitutes inside long-syntax entries of a list", () => {
        const data = new ComposeDocument(yaml, "PORT=9000\nDATA=/srv/web").composeData.envsubstData;
        expect(data.services.web.ports[0].published).toBe("9000");
        expect(data.services.web.volumes[0].source).toBe("/srv/web");
    });

    it("leaves the raw data with its variables", () => {
        const data = new ComposeDocument(yaml, "PORT=9000").composeData.data;
        expect(data.services.web.ports[0].published).toBe("${PORT:-8080}");
    });
});

describe("dockerPortString", () => {
    it("takes the short syntax as it is", () => {
        expect(dockerPortString("127.0.0.1:8080:80/tcp")).toBe("127.0.0.1:8080:80/tcp");
    });

    it("takes a bare number", () => {
        expect(dockerPortString(3000)).toBe("3000");
    });

    it("turns the long syntax into the short one", () => {
        expect(dockerPortString({ target: 80,
            published: 8080 })).toBe("8080:80");
        expect(dockerPortString({ target: 53,
            published: "5353",
            protocol: "udp",
            host_ip: "127.0.0.1" })).toBe("127.0.0.1:5353:53/udp");
    });

    it("gives nothing for something that is not a port", () => {
        expect(dockerPortString(null)).toBe("");
        expect(dockerPortString({})).toBe("");
    });

    it("lets parseDockerPort read a long-syntax entry", () => {
        expect(parseDockerPort({ target: 80,
            published: 8080 }, "host").url).toBe("http://host:8080");
    });
});

describe("socketIOTarget", () => {
    it("connects to the origin, with the base path in the socket.io path", () => {
        expect(socketIOTarget("https://example.com/dockge")).toEqual({
            origin: "https://example.com",
            path: "/dockge/socket.io",
        });
    });

    it("uses the root path for an agent at the root", () => {
        expect(socketIOTarget("http://10.0.0.2:5001")).toEqual({
            origin: "http://10.0.0.2:5001",
            path: "/socket.io",
        });
    });
});
