# CheckNetwork

[한국어](README.md) · [API](docs/API.md) · [Architecture](docs/ARCHITECTURE.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

A Go diagnostic API with a static Web workspace and an Android client. It checks DNS, TCP, HTTP(S), traceroute and server-first SSH/mail greetings, then presents observations, evidence and safe next steps.

For teams, see the [single-organization hosted pilot](service/README.md) (Korean). This separate Linux build supports a local-only console without sign-in, authenticated HTTPS for remote users and an optional API-only Bearer token. All share the same target restrictions. It is not part of v0.1.0. Never expose the personal instance or forward the local port.

## Run a prebuilt package · v0.1.0

1. Download the archive for your computer and `SHA256SUMS` from the [GitHub release](https://github.com/piecer/revealnetworktrouble/releases/tag/v0.1.0). Verify the archive's SHA-256, then extract it into a new folder.
2. In that folder, run the command for your OS in `START-HERE.txt`. The executable defaults to API only. The command sets `CHECKNETWORK_WEB_UI=on` to enable the Web UI.
3. Open `http://127.0.0.1:8080/?lang=en` in your browser. Press `Ctrl+C` in the terminal to stop.

No Go or Docker installation is required. This local mode has no login. Use it only on a trusted personal computer and do not expose it to the network. Check the release notes for platform testing and signing status.

## Measurement location

Web and Android remote-mode checks run on the API server. Android defaults to on-device DNS, TCP, HTTP(S), server-first greeting probes and UDP traceroute without API configuration. Its native 2D graph presents observed paths, unknown spans and explicitly incomplete diagnostic prefixes. Local probing follows the device's default network, including applicable VPN routing; it does not isolate a physical Wi-Fi/mobile-carrier path. Local Geo enrichment, automatic analysis and a native 3D graph are not provided. A remote API does not directly measure the user's device path. Analysis confidence describes the strength of evidence, not the probability of a root cause. An unanswered traceroute hop is not sufficient evidence of a broken link; Geo/ASN context does not establish device location or ownership. See the [Android guide](android/README.md) for resource bounds and the separate physical-device acceptance status.

The source VERSION is `0.1.0`. [Verification of the v0.1.0 tag](https://github.com/piecer/revealnetworktrouble/actions/runs/52987626281) is separate from regular CI and physical-device testing. The project is licensed under [Apache-2.0](LICENSE).

## Optional single-process Web + API

```sh
# The binary default is off; the default Compose stack runs the single-port embedded UI.
CHECKNETWORK_WEB_UI=on GOTOOLCHAIN=go1.27.5 go run ./cmd/checknetwork-api
```

Open `http://127.0.0.1:8080`. No Python Web server or manual API URL is needed: the embedded UI uses the browser page origin, with a read-only API address. After `make build`, run `CHECKNETWORK_WEB_UI=on ./bin/checknetwork-api` without separate Web files. Run it on the affected computer to measure that computer's network; measurements still originate from the API process.

`CHECKNETWORK_ADDR` changes the shared listener. Traceroute still requires a supported external executable; if unavailable, the UI and other checks remain usable but `/readyz` stays 503. The binary default is `CHECKNETWORK_WEB_UI=off`; the default Compose stack turns it on for single-port serving, and published release provenance is validated separately. Use the standalone Web profile below when a separate API origin is required.

## IPAtlas observations

The optional [Linux event converter](docs/IPATLAS-PROBES.md#로컬-관측-파일-변환) checks previously exported ARP or DHCP lease records against an operator-approved list of private IPv4 addresses. It produces a local IPAtlas JSONL file for review, without contacting devices or changing allocations. Missing records do not mean an address is unused. This tool is separate from TCP site monitoring and is not bundled in v0.1.0.

## Docker Compose quick start

Requires Docker daemon, Compose and access to the pinned image sources. Default host ports are loopback-only.

```sh
# Run from the repository root after checking for existing port conflicts.
docker compose up --build --wait
curl --fail http://127.0.0.1:8090/readyz
curl --fail http://127.0.0.1:8090/api/v1/health
```

Browser and API share one origin: `http://localhost:8090`. Container API port: 8080.

For **two ports**, run this instead. The `standalone-web` profile adds the Web service but does not change the API's CORS allowlist, so specify the Web origins in the same command:

```sh
COMPOSE_PROFILES=standalone-web CHECKNETWORK_ALLOWED_ORIGINS=http://localhost:3000,http://127.0.0.1:3000 docker compose up --build --wait
```

Open `http://localhost:3000` or `http://127.0.0.1:3000`. The API URL is `http://localhost:8090`. If you change `CHECKNETWORK_WEB_PORT`, update both Web origins to match. Allow only origins you control. `CHECKNETWORK_API_PORT=18090` changes the host publication and the standalone Web build-time API default together, so rebuild the Web image when changing it.

Stop the default stack with `docker compose down` or the two-port stack with `docker compose --profile standalone-web down`.

`/livez` checks process liveness; `/readyz` includes startup traceroute capability and draining; `/api/v1/health` reports build identity. A successful health response does not prove readiness or release provenance.

## Go + static Web quick start

Requires Go 1.22+ (the verified CI toolchain is Go 1.27.5), Python 3 and a supported platform traceroute executable. Missing/failed startup traceroute capability makes readiness return 503.

```sh
# Terminal 1: default API bind is 127.0.0.1:8080.
GOTOOLCHAIN=go1.27.5 go run ./cmd/checknetwork-api
```

```sh
# Terminal 2: bind the static server narrowly as well.
python3 -m http.server 3000 --bind 127.0.0.1 --directory frontend
```

Open `http://localhost:3000`, expand API connection settings and set `http://localhost:8080`. Static/canonical Web defaults to port 9090, direct Go to 8080 and default Compose to 8090. If port 3000 is occupied, select another Web port and set the matching `CHECKNETWORK_ALLOWED_ORIGINS`.

```sh
# Terminal 3: actual report request; individual failed checks are still observations.
curl --fail -X POST http://127.0.0.1:8080/api/v1/reports \
  -H 'Content-Type: application/json' \
  -d '{"timeout_ms":5000,"targets":[{"kind":"dns","address":"example.com"},{"kind":"https","address":"https://example.com"}]}'
```

## External LLM tools

Use the [integration guide](docs/LLM.md), [self-contained OpenAPI 3.1 file](docs/openapi.json) and [document index](llms.txt). Set a trusted API origin in a private import copy; keep Bearer credentials in the connector, not the prompt. Start with `getChecks`, then call `createReport` once for authorized targets. Measurements originate at the API host. HTTP 200 can contain failed checks. `lookupIPContext` is a separate, consent-based lookup; never send every hop automatically.

## Typical workflows

| Symptom | Checks | Interpretation |
|---|---|---|
| Hostname cannot be reached | DNS plus TCP to the endpoint | Separate resolver observations from endpoint connection failures. |
| HTTPS fails | HTTPS, optionally TCP 443 | Distinguish certificate/trust/hostname errors from connection and response-read failures. Do not disable verification as a fix. |
| Route appears unstable | Repeated traceroute and target filtering | Review completed attempts, unavailable observations and limitations before attributing a failure. |

For intermittent problems, set **Runs per check** in Web diagnostics to 2–10 (default 1). This applies to each check except traceroute. The timeout is per run. Summary counts reflect each check's final result, so a final success can hide earlier failures. **Repeated checks** shows the success rate across observed runs and latency (p50, p95 and their difference) for successful runs only.

Service checks observe server-first greetings only; they do not test authentication, commands, STARTTLS, mailboxes or end-to-end transactions. Human reports are the default review surface; raw JSON requires privacy care.

## TLS certificate renewal

Open **TLS certificates** (`?lang=en#tls-expiry`), paste one authorized domain or HTTPS URL per line and select **Save to list**. **Check all** verifies the leaf certificate at each original host from the API server without following redirects. Filter by expiry within 7 or 30 days (including the next 7), already expired, or failed. Times are UTC. Recheck or remove individual sites after renewal.

Up to 100 unique HTTPS origins are saved in this browser profile for this Web origin, without paths or queries. Results are snapshots, not scheduled alerts. Reloading restores the list without making requests; check again for new dates.

## Web workspace

Use **Collapse sidebar** for an icon-only rail. On narrow screens the same menu moves to the top. The moon/sun button next to **API settings** switches between light and dark mode. The browser remembers your choice unless local storage is blocked, in which case it applies only to the current page. The screenshots below show the previous layout.

- Diagnostics shows up to three candidates on the first page. Page through the remaining findings and expand their evidence. HTTP(S) phase bars describe the last response; an unobserved phase is not zero milliseconds.
- **Additional observations** can compare the first IPv4 and IPv6 addresses for TCP or send DNS names to the server’s configured reference resolver for a selected record type. Only the reference result and count are shown, not the record contents. See the [API limits](docs/API.md).
- Save the raw JSON and use **Compare with a saved report** on a later run (8 MiB maximum). The browser matches exact check type and address, flags duplicates, and does not upload or automatically retain the file. Review it for sensitive addresses before sharing.
- An offline map does not make enrichment offline. To avoid sending public route IPs to the default GeoIP service, use `CHECKNETWORK_GEOIP=off` or set `CHECKNETWORK_GEOIP=offline` and `CHECKNETWORK_GEOIP_DB` to an [operator-provided CSV](docs/OPERATIONS.md). Missing entries do not fall back to online GeoIP. Separately requested IP context lookups can still contact outside services.

The UI provides integrated diagnostics, 2D/optional 3D topology, an offline Geo map, local IP labels and local common-prefix CIDR/range calculations. 2D/3D modes project the same facts and do not change diagnosis. A common prefix does not prove an observed common route segment.

![Actual local API diagnostics](docs/images/diagnostics.png)

![Topology rendered from a fixed producer fixture](docs/images/topology.png)

![Offline Geo map rendered from a fixed producer fixture](docs/images/geo-map.png)

![IPv4/IPv6 common prefixes calculated locally in the browser](docs/images/common-prefix.png)

Screenshot sources, hashes and reproduction conditions are recorded in [screenshot provenance](docs/images/PROVENANCE.md). Fixture replay screenshots demonstrate the UI, not successful live external diagnostics or a deployed release. Earlier stage counts and the pre-existing common-route draft are preserved in [implementation history](docs/archive/IMPLEMENTATION-HISTORY.md).

## Android

Canonical Android gates require a Linux host, Python 3, a C11 host compiler/linker and Linux development headers, JDK 17, Android platform 37.0, build-tools 36.0.0, NDK 27.2.12479018 and CMake 3.22.1. Environment verification does not automatically install these dependencies. See the complete [Android prerequisites](android/README.md); the host JNI tests are Linux-specific.

```sh
# Prepare JDK/SDK first; invoke from the repository root.
make android-wrapper-verify
make android-env
make android-test
make android-lint
make android-assemble
```

Local mode needs no API URL or token in either build variant. Enable **Use remote API** only when measurements should originate from a configured server; release remote mode and public credentials require HTTPS. Explicit local HTTP diagnostics use bounded raw sockets without credentials, cookies, redirects or body downloads; this does not relax the remote API policy. Raw JSON sharing uses a confirmed private-cache content URI; the process-observed lease cannot forcibly expire an already opened descriptor or a recipient's copy. Physical-device/TalkBack acceptance is separate from JVM/Robolectric loopback tests. See [Android usage and limits](android/README.md).

## Deployment security

`trusted-local` is unauthenticated and permits private-network checks. Non-loopback direct binding requires exact `CHECKNETWORK_EXPOSE_TRUSTED_LOCAL=yes`, but acknowledgement is not authentication or a firewall. Use `public` mode, an API key, a positive rate limit and a TLS reverse proxy for exposed access. CORS is not authentication. Backend rate limiting uses the actual connection IP, so clients behind one proxy share its quota. See [SECURITY.md](SECURITY.md) and [operations](docs/OPERATIONS.md).

## Development

```sh
# Node (^22.22.2 || ^24.15.0 || >=26.0.0), Go, Python 3, Git and make are required; Full also needs Android tooling.
export GOTOOLCHAIN=go1.27.5
make ci-quick
make ci-workflows
make ci-security
make ci
```

After installing frontend dependencies, `make test` needs neither Docker nor internet access. The Compose contract is enforced in the default suite by a pure-Go resolver, so it runs regardless of the CLI being installed. For offline use, select an installed Go 1.22+ with `GOTOOLCHAIN=local make test`. `make test-integration` separately cross-checks the same contract against the Docker Compose CLI and requires that CLI; it resolves configuration without starting containers or using a daemon, and skips only that cross-check when the CLI is absent.

See [CI](docs/CI.md), [testing](docs/TESTING.md), [verification evidence](docs/archive/PHASE2-VERIFICATION.md), [plan](ROADMAP.md) and [changelog](CHANGELOG.md). Local automation does not establish hosted required-check enforcement, exact-SHA release reproducibility or physical Chrome/Firefox/Safari, screen-reader, Android and TLS-proxy acceptance.
