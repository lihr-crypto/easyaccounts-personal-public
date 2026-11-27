FROM --platform=linux/amd64 775495797/easyaccounts-server@sha256:1ec6e88ba5787db7cd8f331f3f1e70ccbac145b7f2cde9a37e92b9122dc8d348 AS upstream
FROM eclipse-temurin:17-jdk-jammy AS compile
WORKDIR /build
COPY --from=upstream /Ledger/app/YD_JZ-SNAPSHOT.jar app.jar
COPY backend-extension/src/ src/
COPY backend-extension/shortcut-ingress.xml backend-extension/book-profile.xml ./
RUN jar xf app.jar BOOT-INF/classes BOOT-INF/lib \
    && javac -parameters -proc:none -encoding UTF-8 -cp "BOOT-INF/classes:BOOT-INF/lib/*" \
       -d patch/BOOT-INF/classes src/com/deepblue/yd_jz/shortcut/*.java src/com/deepblue/yd_jz/service/AccountService.java \
    && mkdir -p patch/BOOT-INF/classes/db/changelog \
    && cp shortcut-ingress.xml book-profile.xml patch/BOOT-INF/classes/db/changelog/ \
    && cp BOOT-INF/classes/db/changelog/db.changelog-master.yaml patch/BOOT-INF/classes/db/changelog/ \
    && printf '\n  - include:\n      file: db/changelog/shortcut-ingress.xml\n  - include:\n      file: db/changelog/book-profile.xml\n' >> patch/BOOT-INF/classes/db/changelog/db.changelog-master.yaml \
    && jar uf app.jar -C patch BOOT-INF
FROM eclipse-temurin:17-jre-jammy
WORKDIR /Ledger
COPY --from=compile /build/app.jar /Ledger/app/YD_JZ-SNAPSHOT.jar
CMD ["java", "-Duser.timezone=Asia/Tokyo", "-XX:MaxRAM=512m", "-Xss512k", "-XX:+UseSerialGC", "-jar", "/Ledger/app/YD_JZ-SNAPSHOT.jar"]
