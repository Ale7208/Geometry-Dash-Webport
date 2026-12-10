# Self-hosting the Boomlings proxy

This guide documents the self-hosting setup described by [caleb1248 in issue #116](https://github.com/Ale7208/Geometry-Dash-Webport/issues/116). It keeps the contributor's confirmed details separate from steps that were not included in the issue, so readers do not mistake assumptions for his exact procedure.

## What the contributor shared

caleb1248 reported the following setup:

1. **Proxy source:** The server uses the code from [Ale7208/gd-proxy commit `3488828495cb4492c4e6123b75086525e1dd0810`](https://github.com/Ale7208/gd-proxy/commit/3488828495cb4492c4e6123b75086525e1dd0810).
2. **Host machine:** The proxy runs on a very old mini PC.
3. **Operating system:** That mini PC runs Ubuntu Server.
4. **Public access:** The server is exposed through Cloudflare Tunnels.
5. **Why this helped:** In the contributor's case, running the proxy from a machine outside a cloud hosting provider avoided the IP blocks they had encountered. This is an observation about that setup, not a guarantee that every residential connection will work.
6. **Capacity warning:** The contributor said the server receives at most a few hundred requests per day.
7. **Scale warning:** They explicitly cautioned that this is probably not suitable for a proxy expected to handle around a million requests every few days.

## What is in the referenced proxy commit

The referenced commit contains a Node.js HTTP server implementation:

- `server.ts` is the server entry point.
- `package.json` declares Node.js `>=20`.
- The server listens on `0.0.0.0`, using the `PORT` environment variable or port `3000` by default.
- Requests use the `?url=` query parameter with the target URL.
- The implementation allows the Boomlings, RobTop Games, Newgrounds and Geometry Dash CDN hostnames listed in the source.
- It handles GET, HEAD, POST and OPTIONS requests.

See the [exact source commit](https://github.com/Ale7208/gd-proxy/commit/3488828495cb4492c4e6123b75086525e1dd0810) before deploying. Do not assume that the current default branch of that repository is identical to the version used by the contributor.

## Deployment outline

The contributor confirmed the machine, operating system, proxy source and tunnel approach, but did **not** publish a command-by-command installation procedure. The outline below describes the components that must be connected; it is not a transcript of commands supplied by caleb1248.

1. Choose a machine that can remain powered on and connected to the Internet. The reported example was an old mini PC.
2. Install and configure Ubuntu Server on that machine.
3. Obtain the proxy source at the exact commit linked above, rather than silently substituting a newer revision.
4. Prepare a compatible Node.js runtime. The referenced `package.json` declares Node.js 20 or newer. Check the source repository for the correct TypeScript execution/build procedure before starting `server.ts`; the referenced commit does not document a complete install or start command.
5. Start the proxy as a local service and confirm which port it listens on. The source defaults to port `3000`, unless `PORT` is set.
6. Configure a Cloudflare Tunnel to publish a hostname and forward requests to the proxy service on the mini PC. The contributor only stated that they used Cloudflare Tunnels; they did not share the tunnel creation commands, dashboard settings, hostname, or ingress configuration.
7. Test the public hostname using the proxy's `?url=` request format and verify that the upstream response is returned before using it in a Webport proxy list.
8. Monitor the machine, network connection and request volume. The contributor's few-hundred-requests-per-day workload should not be treated as evidence that the same hardware can handle much larger traffic.

## Important limitations

- **No guarantee against IP blocks:** The reported result depended on the contributor's own network and hosting environment. It may not work on every ISP or connection.
- **Not a high-traffic service:** The contributor specifically warned against assuming this small self-hosted machine can serve roughly a million requests every few days.
- **Keep the source pinned:** Review the exact commit and its allowed-host checks before making changes.
- **Do not expose an unrestricted forward proxy:** Keep the proxy limited to the intended upstream hosts and monitor its public endpoint.
- **Missing reproducibility details:** The issue does not specify the mini PC model, Ubuntu release, Node installation method, exact install/start commands, Cloudflare Tunnel configuration, domain setup, or performance measurements beyond the approximate request volume.

## Source and attribution

The hardware, operating system, tunnel deployment, reason it helped, and traffic estimate above are attributed to caleb1248's [comment on issue #116](https://github.com/Ale7208/Geometry-Dash-Webport/issues/116#issuecomment-7552291607). The implementation details are taken from the [referenced gd-proxy commit](https://github.com/Ale7208/gd-proxy/commit/3488828495cb4492c4e6123b75086525e1dd0810).

This is a community-provided self-hosting approach, not an officially supported or capacity-tested hosting recommendation for the Webport.
