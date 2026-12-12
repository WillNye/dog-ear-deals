"""A TCP tap between the Lambda Web Adapter and the Runtime API (runs inside the container): forwards every byte both
ways and logs, to stderr, when each piece of an invocation response sent by the adapter arrives, its size and how
many NDJSON `item` lines it holds.

Usage: python3 tcp_tap.py <listen host:port> <runtime api host:port>
"""

import asyncio
import sys
import time

START = time.monotonic()


def log(message: str) -> None:
    print(f"[tap {time.monotonic() - START:8.3f}s] {message}", file=sys.stderr, flush=True)


async def pipe(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, *, from_adapter: bool) -> None:
    in_response = False
    try:
        while data := await reader.read(65536):
            if from_adapter:
                request_line = data.split(b"\r\n", 1)[0]
                if request_line.startswith(b"POST ") and request_line.endswith(b"/response HTTP/1.1"):
                    in_response = True
                    streaming = b"lambda-runtime-function-response-mode: streaming" in data.lower()
                    log(f"response starts ({'streaming' if streaming else 'buffered'}), {len(data)} bytes")
                elif in_response and request_line.startswith(b"GET "):
                    in_response = False  # the adapter asks for the next invocation
                elif in_response:
                    log(f"response chunk {len(data)} bytes, items={data.count(b'"type":"item"')}")
            writer.write(data)
            await writer.drain()
    finally:
        writer.close()


async def main(listen: str, target: str) -> None:
    async def handle(adapter_reader: asyncio.StreamReader, adapter_writer: asyncio.StreamWriter) -> None:
        host, port = target.split(":")
        api_reader, api_writer = await asyncio.open_connection(host, int(port))
        await asyncio.gather(
            pipe(adapter_reader, api_writer, from_adapter=True), pipe(api_reader, adapter_writer, from_adapter=False)
        )

    host, port = listen.split(":")
    server = await asyncio.start_server(handle, host, int(port))
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1], sys.argv[2]))
