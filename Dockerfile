FROM golang@sha256:3e9fdd830830e9c6005d172aefd8a14aa1fd193c9975c6cb244b7810173f6d1a AS build
ARG VERSION
ARG REVISION
ARG SOURCE_DATE_EPOCH
WORKDIR /src
COPY go.mod ./
COPY backend ./backend
COPY cmd ./cmd
# The optional UI is compiled into the API binary; never copy frontend development files.
COPY frontend/embed.go frontend/index.html frontend/styles.css frontend/app.js frontend/lexicon.js frontend/diagnostics.js frontend/ip-context-view.js frontend/ip-labels.js frontend/tls-inventory.js frontend/ui-helpers.js frontend/common-prefix.js frontend/state.js frontend/topology-model.js frontend/topology-renderer.js frontend/geo-map.js frontend/topology-presentation.js frontend/topology-visualizer.js ./frontend/
RUN test -n "${SOURCE_DATE_EPOCH}" && \
    CGO_ENABLED=0 SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH}" go build -trimpath -buildvcs=false \
      -ldflags="-s -w -buildid= -X main.version=${VERSION} -X main.revision=${REVISION}" \
      -o /checknetwork-api ./cmd/checknetwork-api && \
    test "$(go version -m /checknetwork-api | sed -n '1p')" = '/checknetwork-api: go1.27.5' && \
    touch -d "@${SOURCE_DATE_EPOCH}" /checknetwork-api

FROM alpine@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS traceroute
ADD --checksum=sha256:0409f348956dc74b83701cf48294f58ab6424e6f717e0f912687bb89d09026de https://dl-cdn.alpinelinux.org/alpine/v3.20/community/x86_64/traceroute-2.1.5-r0.apk /tmp/traceroute.apk
RUN tar -xzf /tmp/traceroute.apk -C / usr/bin/traceroute && \
    rm -f /tmp/traceroute.apk && \
    test -x /usr/bin/traceroute

FROM alpine@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
ARG VERSION
ARG REVISION
ARG SOURCE_DATE_EPOCH
LABEL org.opencontainers.image.version=$VERSION \
      org.opencontainers.image.revision=$REVISION
COPY --from=traceroute /usr/bin/traceroute /traceroute
ENV PATH="/:${PATH}"
RUN test -n "$SOURCE_DATE_EPOCH" && test -x /traceroute
COPY --from=build /checknetwork-api /checknetwork-api
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/checknetwork-api"]
