FROM docker:29.10.1-cli@sha256:4e60c31615e83523afbb59773b25d055c0da9edcd5f80a4c6a6eebad49de1a25 AS docker-cli
FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS node-runtime
FROM jenkins/jenkins:lts-jdk21@sha256:161ec15b027ea80911256552191034bf2aaede1aa39dd06ca1fef60d9b585be5

USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends jq openssl util-linux \
    && rm -rf /var/lib/apt/lists/*
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/ /usr/local/libexec/docker/cli-plugins/
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
COPY plugins.txt /usr/share/jenkins/ref/plugins.txt
RUN jenkins-plugin-cli --latest=false --plugin-file /usr/share/jenkins/ref/plugins.txt \
    && test "$(wc -l < /usr/share/jenkins/ref/plugins.txt)" = "$(find /usr/share/jenkins/ref/plugins -name '*.jpi' | wc -l)"
