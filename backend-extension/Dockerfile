ARG BUILDPLATFORM=linux/arm64
FROM --platform=linux/amd64 775495797/easyaccounts-server:2.7.0 AS upstream
FROM --platform=$BUILDPLATFORM eclipse-temurin:17-jdk-jammy AS compile
WORKDIR /build
COPY --from=upstream /Ledger/app/YD_JZ-SNAPSHOT.jar app.jar
COPY src/ src/
COPY shortcut-ingress.xml shortcut-ingress.xml
COPY book-profile.xml book-profile.xml
RUN jar xf app.jar BOOT-INF/classes BOOT-INF/lib \
    && javac -parameters -proc:none -encoding UTF-8 -cp "BOOT-INF/classes:BOOT-INF/lib/*" \
       -d patch/BOOT-INF/classes src/com/deepblue/yd_jz/shortcut/*.java src/com/deepblue/yd_jz/service/AccountService.java \
    && mkdir -p patch/BOOT-INF/classes/db/changelog \
    && cp shortcut-ingress.xml patch/BOOT-INF/classes/db/changelog/shortcut-ingress.xml \
    && cp book-profile.xml patch/BOOT-INF/classes/db/changelog/book-profile.xml \
    && cp BOOT-INF/classes/db/changelog/db.changelog-master.yaml patch/BOOT-INF/classes/db/changelog/ \
    && printf '\n  - include:\n      file: db/changelog/shortcut-ingress.xml\n' >> patch/BOOT-INF/classes/db/changelog/db.changelog-master.yaml \
    && printf '\n  - include:\n      file: db/changelog/book-profile.xml\n' >> patch/BOOT-INF/classes/db/changelog/db.changelog-master.yaml \
    && jar uf app.jar -C patch BOOT-INF
FROM --platform=linux/amd64 775495797/easyaccounts-server:2.7.0
COPY --from=compile /build/app.jar /Ledger/app/YD_JZ-SNAPSHOT.jar
