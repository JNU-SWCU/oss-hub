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
RUN set -e; \
    jenkins-plugin-cli --latest=false --plugin-file /usr/share/jenkins/ref/plugins.txt; \
    for plugin in /usr/share/jenkins/ref/plugins/*.jpi; do \
        unzip -p "$plugin" META-INF/MANIFEST.MF > /var/run/plugin-manifest; \
        awk -F ': ' '/^Short-Name: / {name=$2} /^Plugin-Version: / {version=$2} END {sub(/\r$/, "", name); sub(/\r$/, "", version); if (!name || !version) exit 1; print name ":" version}' /var/run/plugin-manifest; \
    done > /var/run/plugin-closure; \
    LC_ALL=C sort -o /var/run/plugin-closure /var/run/plugin-closure; \
    LC_ALL=C sort /usr/share/jenkins/ref/plugins.txt > /var/run/plugin-pins; \
    diff -u /var/run/plugin-pins /var/run/plugin-closure; \
    rm /var/run/plugin-manifest /var/run/plugin-closure /var/run/plugin-pins
