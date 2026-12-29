# shellcheck shell=sh disable=SC2034
# Action screen and module list texts for every language but English, which is in action.sh itself
# and is what shows for a text missing here. Loaded by as_texts in as_store.sh.
# T_hints: first half|second half, one per line, menu names as the WebUI has them.
case "$AS_LANG" in
tr)
    T_z1="Zygisk yok, STRONG geçmez"
    T_z2="önce Zygisk Next kur"
    T_z3="(ya da başka bir Zygisk sürümü)"
    T_z4="yeniden başlat, Action'a tekrar bas"
    T_e2="kurulum bozuk, modülü tekrar kur"
    T_init="başlatılıyor..."
    T_apps="uygulama"
    T_ckb="özel keybox"
    T_match="eşleşen:"
    T_auto="otomatik için WebUI'den kapat"
    T_ckb_no="özel keybox seçilmemiş"
    T_kb_chk="keybox kontrol ediliyor..."
    T_net1="internet yok, keybox alınamadı"
    T_net2="bağlan, tekrar bas (ya da bekle)"
    T_kb_new="yeni keybox"
    T_ok="tamam"
    T_kb_fail="keybox alınamadı"
    T_srv1="sunucuya ulaşılamadı, eskisi kaldı"
    T_srv2="sunucuya ulaşılamadı, keybox yok"
    T_kb_na="keybox indirme kullanılamıyor"
    T_sync="eşitlendi:"
    T_mfr="bildirilen marka:"
    T_fpset="parmak izi ayarı:"
    T_lite1="PIF içermeyen sürüm"
    T_lite2="sadece doğrulama + keybox"
    T_cpif="özel pif, indirme atlandı"
    T_fpauto="otomatik için WebUI'den aç"
    T_fp_get="parmak izi alınıyor..."
    T_fp_fb="yedek yöntem deneniyor"
    T_fp_ok="parmak izi tamam"
    T_fp_cur="parmak izi güncel"
    T_fp_off="parmak izi ayarlandı (çevrimdışı)"
    T_fp_fail="parmak izi alınamadı"
    T_unk="bilinmiyor"
    T_zend="Zygisk hâlâ yok, yukarı bak"
    T_done="bitti"
    T_desc="Strong Play Integrity için gereken her şey tek modülde"
    T_descl="PIF'siz Lite sürüm: donanım doğrulaması ve kendini yenileyen keybox"
    T_hints="checker'da sadece DEVICE mi yeşil?|Play Store'dan yeniden kur
sadece BASIC mi yeşil?|bluejay, cubs ya da tangorpro dene
BASIC ve DEVICE var, STRONG yok mu?|keybox banlı, yenisini seç
hepsi kırmızı mı?|keybox iptal edilmiş, yenisini seç
seçecek yeni keybox yok mu?|yenisini beklemekten başka çare yok
checker'sız kontrol mü lazım?|WebUI > Sorun çözme
Shamiko kullanma, artık eski|Zygisk Next root'u kendisi gizler
başka keybox mu lazım?|WebUI > Özel keybox
bir uygulama hâlâ mı algılıyor?|WebUI > Hedef uygulamalar, işaretle
bir uygulamaya ayrı keybox mu?|WebUI > Hedef uygulamalar
başka Pixel parmak izi mi?|WebUI > Gelişmiş > Beta
STRONG düşünce haber mi verilsin?|WebUI > Durum bildirimi
çok sık ya da seyrek mi bakıyor?|WebUI > Kontrol aralığı
hiçbir şey çalışmıyor mu?|diğer modülleri kaldır, tekrar dene
bir şey mi çalışmıyor?|WebUI > Sorun çözme
yardım mı isteyeceksin?|WebUI > Log topla, gönder" ;;
ru)
    T_z1="Zygisk не найден, STRONG не пройдёт"
    T_z2="сначала установите Zygisk Next"
    T_z3="(или любой форк Zygisk)"
    T_z4="перезагрузитесь и нажмите снова"
    T_e2="установка повреждена, прошейте снова"
    T_init="запуск..."
    T_apps="прилож."
    T_ckb="свой keybox"
    T_match="совпадает с"
    T_auto="для авто отключите в WebUI"
    T_ckb_no="свой keybox не выбран"
    T_kb_chk="проверка keybox..."
    T_net1="нет сети, keybox не загружен"
    T_net2="подключитесь и нажмите снова"
    T_kb_new="новый keybox"
    T_ok="в порядке"
    T_kb_fail="не удалось загрузить keybox"
    T_srv1="сервер недоступен, оставлен прежний"
    T_srv2="сервер недоступен, keybox пока нет"
    T_kb_na="загрузка keybox недоступна"
    T_sync="согласовано с"
    T_mfr="производитель:"
    T_fpset="задайте fingerprint:"
    T_lite1="сборка без PIF"
    T_lite2="только аттестация + keybox"
    T_cpif="свой pif, загрузка пропущена"
    T_fpauto="для авто включите в WebUI"
    T_fp_get="загрузка fingerprint..."
    T_fp_fb="пробуем запасной способ"
    T_fp_ok="fingerprint в порядке"
    T_fp_cur="fingerprint актуален"
    T_fp_off="fingerprint задан (офлайн)"
    T_fp_fail="ошибка fingerprint"
    T_unk="неизвестно"
    T_zend="Zygisk ещё нет, см. выше"
    T_done="готово"
    T_desc="Всё для Strong Play Integrity в одном модуле"
    T_descl="Lite-версия без PIF: аппаратная аттестация и автообновление keybox"
    T_hints="в чекере зелёный только DEVICE?|переустановите его из Play Store
зелёный только BASIC?|bluejay, cubs или tangorpro
BASIC и DEVICE есть, STRONG нет?|keybox забанен, выберите другой
всё красное?|keybox отозван, выберите другой
нет нового keybox?|остаётся только подождать
проверить без чекера?|WebUI > Решения
Shamiko устарел, не нужен|Zygisk Next сам скрывает root
нужен другой keybox?|WebUI > Свой keybox
приложение что-то видит?|WebUI > Целевые приложения, отметьте его
приложению нужен свой keybox?|WebUI > Целевые приложения
нужен другой Pixel?|WebUI > Дополнительно > Beta
сообщать, если STRONG пропал?|WebUI > Уведомление о статусе
проверка слишком частая?|WebUI > Интервал
совсем ничего не работает?|удалите другие модули и повторите
что-то не работает?|WebUI > Решения
нужна помощь?|WebUI > Собрать логи, отправьте" ;;
es)
    T_z1="falta Zygisk, STRONG no pasará"
    T_z2="instala antes Zygisk Next"
    T_z3="(o cualquier fork de Zygisk)"
    T_z4="reinicia y pulsa Action otra vez"
    T_e2="instalación dañada, reinstala"
    T_init="iniciando..."
    T_apps="apps"
    T_ckb="keybox propio"
    T_match="coincide con"
    T_auto="desactívalo en WebUI para auto"
    T_ckb_no="keybox propio sin elegir"
    T_kb_chk="comprobando keybox..."
    T_net1="sin internet, keybox no descargado"
    T_net2="conéctate y pulsa otra vez"
    T_kb_new="keybox nuevo"
    T_ok="correcto"
    T_kb_fail="falló la descarga del keybox"
    T_srv1="sin servidor, se mantiene el actual"
    T_srv2="sin servidor, aún no hay keybox"
    T_kb_na="descarga de keybox no disponible"
    T_sync="sincronizado con"
    T_mfr="fabricante indicado:"
    T_fpset="elige el fingerprint en:"
    T_lite1="versión sin PIF"
    T_lite2="solo atestación + keybox"
    T_cpif="pif propio, sin descarga"
    T_fpauto="actívalo en WebUI para auto"
    T_fp_get="obteniendo fingerprint..."
    T_fp_fb="probando la alternativa"
    T_fp_ok="fingerprint correcto"
    T_fp_cur="fingerprint al día"
    T_fp_off="fingerprint puesto (sin conexión)"
    T_fp_fail="falló el fingerprint"
    T_unk="desconocido"
    T_zend="aún falta Zygisk, mira arriba"
    T_done="listo"
    T_desc="Todo lo necesario para Strong Play Integrity en un solo módulo"
    T_descl="Versión Lite, sin PIF: atestación de hardware y keybox que se actualiza sola"
    T_hints="¿solo DEVICE en verde?|reinstala el checker de Play Store
¿solo BASIC en verde?|prueba bluejay, cubs o tangorpro
¿BASIC y DEVICE, sin STRONG?|keybox vetado, elige otro
¿todo en rojo?|keybox revocado, elige otro
¿no hay keybox nuevo?|solo queda esperar uno
¿comprobar sin checker?|WebUI > Soluciones
no uses Shamiko, está obsoleto|Zygisk Next ya oculta el root
¿necesitas otro keybox?|WebUI > Keybox propio
¿una app aún detecta algo?|WebUI > Apps objetivo, márcala
¿una app con su propio keybox?|WebUI > Apps objetivo
¿quieres otro Pixel?|WebUI > Avanzado > Beta
¿aviso si cae STRONG?|WebUI > Notificación de estado
¿comprueba demasiado o poco?|WebUI > Intervalo
¿no funciona nada?|quita los demás módulos y reintenta
¿algo no funciona?|WebUI > Soluciones
¿pides ayuda?|WebUI > Recoger registros, envíalos" ;;
pt)
    T_z1="sem Zygisk, STRONG não passa"
    T_z2="instale antes o Zygisk Next"
    T_z3="(ou qualquer fork do Zygisk)"
    T_z4="reinicie e toque em Action de novo"
    T_e2="instalação corrompida, reinstale"
    T_init="iniciando..."
    T_apps="apps"
    T_ckb="keybox próprio"
    T_match="corresponde a"
    T_auto="desative na WebUI para automático"
    T_ckb_no="keybox próprio não definido"
    T_kb_chk="verificando keybox..."
    T_net1="sem internet, keybox não baixado"
    T_net2="conecte-se e toque de novo"
    T_kb_new="novo keybox"
    T_ok="ok"
    T_kb_fail="falha ao baixar o keybox"
    T_srv1="servidor fora, mantido o atual"
    T_srv2="servidor fora, ainda sem keybox"
    T_kb_na="download de keybox indisponível"
    T_sync="sincronizado com"
    T_mfr="fabricante informado:"
    T_fpset="defina o fingerprint em:"
    T_lite1="versão sem PIF"
    T_lite2="só atestação + keybox"
    T_cpif="pif próprio, sem download"
    T_fpauto="ative na WebUI para automático"
    T_fp_get="buscando fingerprint..."
    T_fp_fb="tentando a alternativa"
    T_fp_ok="fingerprint ok"
    T_fp_cur="fingerprint atualizado"
    T_fp_off="fingerprint definido (offline)"
    T_fp_fail="falha no fingerprint"
    T_unk="desconhecido"
    T_zend="ainda sem Zygisk, veja acima"
    T_done="pronto"
    T_desc="Tudo o que você precisa para Strong Play Integrity em um só módulo"
    T_descl="Versão Lite, sem PIF: atestação de hardware e keybox que se atualiza sozinha"
    T_hints="só DEVICE verde no checker?|reinstale-o pela Play Store
só BASIC verde?|tente bluejay, cubs ou tangorpro
BASIC e DEVICE, sem STRONG?|keybox banido, escolha outro
tudo vermelho?|keybox revogado, escolha outro
nenhum keybox novo?|resta esperar por um
verificar sem checker?|WebUI > Soluções
não use Shamiko, está obsoleto|o Zygisk Next já oculta o root
precisa de outro keybox?|WebUI > Keybox próprio
um app ainda detecta algo?|WebUI > Apps alvo, marque-o
um app com keybox próprio?|WebUI > Apps alvo
quer outro Pixel?|WebUI > Avançado > Beta
aviso quando STRONG cair?|WebUI > Notificação de estado
verifica demais ou de menos?|WebUI > Intervalo
nada funciona?|remova os outros módulos e repita
algo não funciona?|WebUI > Soluções
vai pedir ajuda?|WebUI > Coletar logs, envie" ;;
de)
    T_z1="Zygisk fehlt, kein STRONG möglich"
    T_z2="zuerst Zygisk Next installieren"
    T_z3="(oder einen anderen Zygisk-Fork)"
    T_z4="neu starten, Action erneut tippen"
    T_e2="defekt, Modul neu flashen"
    T_init="wird gestartet..."
    T_apps="Apps"
    T_ckb="eigene Keybox"
    T_match="entspricht"
    T_auto="für Auto in der WebUI ausschalten"
    T_ckb_no="keine eigene Keybox gewählt"
    T_kb_chk="Keybox wird geprüft..."
    T_net1="kein Internet, Keybox nicht geladen"
    T_net2="verbinden und erneut tippen"
    T_kb_new="neue Keybox"
    T_ok="ok"
    T_kb_fail="Keybox-Download fehlgeschlagen"
    T_srv1="Server nicht erreichbar, alte bleibt"
    T_srv2="Server nicht erreichbar, keine Keybox"
    T_kb_na="Keybox-Download nicht verfügbar"
    T_sync="abgeglichen mit"
    T_mfr="Hersteller gemeldet:"
    T_fpset="Fingerprint wählen in:"
    T_lite1="Version ohne PIF"
    T_lite2="nur Attestierung + Keybox"
    T_cpif="eigene PIF, kein Download"
    T_fpauto="für Auto in der WebUI einschalten"
    T_fp_get="Fingerprint wird geladen..."
    T_fp_fb="Ersatzweg wird versucht"
    T_fp_ok="Fingerprint ok"
    T_fp_cur="Fingerprint ist aktuell"
    T_fp_off="Fingerprint gesetzt (offline)"
    T_fp_fail="Fingerprint fehlgeschlagen"
    T_unk="unbekannt"
    T_zend="Zygisk fehlt noch, siehe oben"
    T_done="fertig"
    T_desc="Alles für Strong Play Integrity in einem Modul"
    T_descl="Lite-Version ohne PIF: Hardware-Attestierung und Keybox, die sich selbst aktualisiert"
    T_hints="im Checker nur DEVICE grün?|aus dem Play Store neu installieren
nur BASIC grün?|bluejay, cubs oder tangorpro testen
BASIC und DEVICE, kein STRONG?|Keybox gesperrt, andere wählen
alles rot?|Keybox widerrufen, andere wählen
keine neue Keybox da?|dann hilft nur warten
ohne Checker-App prüfen?|WebUI > Hilfe
Shamiko ist veraltet, weglassen|Zygisk Next versteckt Root selbst
andere Keybox nötig?|WebUI > Eigene Keybox
eine App erkennt noch etwas?|WebUI > Ziel-Apps, anhaken
eigene Keybox für eine App?|WebUI > Ziel-Apps
anderer Pixel-Fingerprint?|WebUI > Erweitert > Beta
Hinweis, wenn STRONG wegfällt?|WebUI > Statusbenachrichtigung
prüft zu oft oder zu selten?|WebUI > Intervall
gar nichts geht?|andere Module entfernen, neu testen
etwas geht nicht?|WebUI > Hilfe
Hilfe gesucht?|WebUI > Logs sammeln, senden" ;;
fr)
    T_z1="Zygisk absent, STRONG impossible"
    T_z2="installez d'abord Zygisk Next"
    T_z3="(ou un autre fork de Zygisk)"
    T_z4="redémarrez et relancez Action"
    T_e2="installation abîmée, reflashez"
    T_init="démarrage..."
    T_apps="applis"
    T_ckb="keybox personnelle"
    T_match="correspond à"
    T_auto="désactivez dans WebUI pour l'auto"
    T_ckb_no="keybox personnelle non définie"
    T_kb_chk="vérification de la keybox..."
    T_net1="pas d'internet, keybox non reçue"
    T_net2="connectez-vous et réessayez"
    T_kb_new="nouvelle keybox"
    T_ok="ok"
    T_kb_fail="échec du téléchargement keybox"
    T_srv1="serveur injoignable, keybox gardée"
    T_srv2="serveur injoignable, pas de keybox"
    T_kb_na="téléchargement keybox indisponible"
    T_sync="synchronisé avec"
    T_mfr="fabricant annoncé :"
    T_fpset="fingerprint à régler dans :"
    T_lite1="version sans PIF"
    T_lite2="attestation + keybox seulement"
    T_cpif="pif personnel, pas de téléchargement"
    T_fpauto="activez dans WebUI pour l'auto"
    T_fp_get="récupération du fingerprint..."
    T_fp_fb="essai de la solution de secours"
    T_fp_ok="fingerprint ok"
    T_fp_cur="fingerprint à jour"
    T_fp_off="fingerprint appliqué (hors ligne)"
    T_fp_fail="échec du fingerprint"
    T_unk="inconnu"
    T_zend="toujours pas de Zygisk, voir en haut"
    T_done="terminé"
    T_desc="Tout pour obtenir Strong Play Integrity en un seul module"
    T_descl="Version Lite, sans PIF : attestation matérielle et keybox mise à jour automatiquement"
    T_hints="seul DEVICE est vert ?|réinstallez le checker du Play Store
seul BASIC est vert ?|essayez bluejay, cubs ou tangorpro
BASIC et DEVICE, sans STRONG ?|keybox bannie, prenez-en une autre
tout est rouge ?|keybox révoquée, changez-la
pas de nouvelle keybox ?|il faut attendre la prochaine
vérifier sans appli ?|WebUI > Dépannage
évitez Shamiko, il est dépassé|Zygisk Next cache le root lui-même
besoin d'une autre keybox ?|WebUI > Keybox personnelle
une appli détecte encore ?|WebUI > Applis ciblées, cochez-la
une keybox pour une seule appli ?|WebUI > Applis ciblées
un autre Pixel ?|WebUI > Avancé > Beta
être prévenu si STRONG tombe ?|WebUI > Notification d'état
vérifie trop ou pas assez ?|WebUI > Intervalle
rien ne marche ?|retirez les autres modules
quelque chose ne marche pas ?|WebUI > Dépannage
besoin d'aide ?|WebUI > Collecter les journaux" ;;
it)
    T_z1="Zygisk assente, STRONG non passa"
    T_z2="installa prima Zygisk Next"
    T_z3="(o un altro fork di Zygisk)"
    T_z4="riavvia e tocca di nuovo Action"
    T_e2="installazione rovinata, riflasha"
    T_init="avvio..."
    T_apps="app"
    T_ckb="keybox personale"
    T_match="corrisponde a"
    T_auto="disattiva nella WebUI per auto"
    T_ckb_no="keybox personale non impostata"
    T_kb_chk="controllo keybox..."
    T_net1="niente internet, keybox non presa"
    T_net2="connettiti e tocca di nuovo"
    T_kb_new="nuova keybox"
    T_ok="ok"
    T_kb_fail="download keybox non riuscito"
    T_srv1="server assente, resta l'attuale"
    T_srv2="server assente, ancora senza keybox"
    T_kb_na="download keybox non disponibile"
    T_sync="allineato con"
    T_mfr="produttore indicato:"
    T_fpset="imposta il fingerprint in:"
    T_lite1="versione senza PIF"
    T_lite2="solo attestazione + keybox"
    T_cpif="pif personale, nessun download"
    T_fpauto="attiva nella WebUI per auto"
    T_fp_get="recupero del fingerprint..."
    T_fp_fb="provo l'alternativa"
    T_fp_ok="fingerprint ok"
    T_fp_cur="fingerprint aggiornato"
    T_fp_off="fingerprint impostato (offline)"
    T_fp_fail="fingerprint non riuscito"
    T_unk="sconosciuto"
    T_zend="Zygisk ancora assente, vedi sopra"
    T_done="fatto"
    T_desc="Tutto il necessario per Strong Play Integrity in un solo modulo"
    T_descl="Versione Lite, senza PIF: attestazione hardware e keybox che si aggiorna da sola"
    T_hints="solo DEVICE verde?|reinstalla il checker dal Play Store
solo BASIC verde?|prova bluejay, cubs o tangorpro
BASIC e DEVICE, niente STRONG?|keybox bannata, scegline un'altra
tutto rosso?|keybox revocata, scegline un'altra
nessuna keybox nuova?|non resta che aspettare
controllare senza checker?|WebUI > Soluzioni
non usare Shamiko, è superato|Zygisk Next nasconde già il root
serve un'altra keybox?|WebUI > Keybox personale
un'app rileva ancora qualcosa?|WebUI > App bersaglio, spuntala
un'app con la sua keybox?|WebUI > App bersaglio
vuoi un altro Pixel?|WebUI > Avanzate > Beta
avviso se STRONG cade?|WebUI > Notifica di stato
controlla troppo o troppo poco?|WebUI > Intervallo
non funziona niente?|togli gli altri moduli e riprova
qualcosa non funziona?|WebUI > Soluzioni
chiedi aiuto?|WebUI > Raccogli log, inviali" ;;
id)
    T_z1="Zygisk tidak ada, STRONG gagal"
    T_z2="pasang Zygisk Next dulu"
    T_z3="(atau fork Zygisk lain)"
    T_z4="mulai ulang, ketuk Action lagi"
    T_e2="pemasangan rusak, flash ulang"
    T_init="memulai..."
    T_apps="aplikasi"
    T_ckb="keybox sendiri"
    T_match="cocok dengan"
    T_auto="matikan di WebUI untuk otomatis"
    T_ckb_no="keybox sendiri belum dipilih"
    T_kb_chk="memeriksa keybox..."
    T_net1="tak ada internet, keybox tak diambil"
    T_net2="sambungkan lalu ketuk lagi"
    T_kb_new="keybox baru"
    T_ok="oke"
    T_kb_fail="gagal mengambil keybox"
    T_srv1="server tak terjangkau, tetap yang lama"
    T_srv2="server tak terjangkau, belum ada keybox"
    T_kb_na="pengambilan keybox tak tersedia"
    T_sync="sinkron dengan"
    T_mfr="merek yang dilaporkan:"
    T_fpset="atur fingerprint di:"
    T_lite1="versi tanpa PIF"
    T_lite2="hanya atestasi + keybox"
    T_cpif="pif sendiri, tanpa unduhan"
    T_fpauto="nyalakan di WebUI untuk otomatis"
    T_fp_get="mengambil fingerprint..."
    T_fp_fb="mencoba cara cadangan"
    T_fp_ok="fingerprint oke"
    T_fp_cur="fingerprint sudah terbaru"
    T_fp_off="fingerprint dipasang (offline)"
    T_fp_fail="fingerprint gagal"
    T_unk="tidak diketahui"
    T_zend="Zygisk belum ada, lihat di atas"
    T_done="selesai"
    T_desc="Semua yang dibutuhkan untuk Strong Play Integrity dalam satu modul"
    T_descl="Versi Lite tanpa PIF: atestasi perangkat keras dan keybox yang diperbarui otomatis"
    T_hints="hanya DEVICE yang hijau?|pasang ulang checker dari Play Store
hanya BASIC yang hijau?|coba bluejay, cubs atau tangorpro
BASIC dan DEVICE, tanpa STRONG?|keybox diblokir, pilih yang lain
semuanya merah?|keybox dicabut, pilih yang lain
tak ada keybox baru?|tinggal menunggu saja
cek tanpa aplikasi checker?|WebUI > Solusi
jangan pakai Shamiko, sudah usang|Zygisk Next bisa sembunyikan root
butuh keybox lain?|WebUI > Keybox sendiri
aplikasi masih mendeteksi?|WebUI > Aplikasi target, centang
keybox khusus satu aplikasi?|WebUI > Aplikasi target
mau Pixel lain?|WebUI > Lanjutan > Beta
kabari saat STRONG hilang?|WebUI > Notifikasi status
terlalu sering atau jarang cek?|WebUI > Interval
tidak ada yang jalan?|hapus modul lain, coba lagi
ada yang tidak jalan?|WebUI > Solusi
minta bantuan?|WebUI > Kumpulkan log, kirim" ;;
vi)
    T_z1="không có Zygisk, STRONG không đạt"
    T_z2="hãy cài Zygisk Next trước"
    T_z3="(hoặc bản Zygisk khác)"
    T_z4="khởi động lại rồi bấm Action"
    T_e2="cài đặt lỗi, hãy flash lại"
    T_init="đang khởi động..."
    T_apps="ứng dụng"
    T_ckb="keybox riêng"
    T_match="khớp với"
    T_auto="tắt trong WebUI để tự động"
    T_ckb_no="chưa chọn keybox riêng"
    T_kb_chk="đang kiểm tra keybox..."
    T_net1="không có mạng, chưa tải keybox"
    T_net2="kết nối mạng rồi bấm lại"
    T_kb_new="keybox mới"
    T_ok="ổn"
    T_kb_fail="tải keybox thất bại"
    T_srv1="không tới được máy chủ, giữ bản cũ"
    T_srv2="không tới được máy chủ, chưa có keybox"
    T_kb_na="không tải được keybox"
    T_sync="đã đồng bộ với"
    T_mfr="hãng được báo:"
    T_fpset="đặt fingerprint trong:"
    T_lite1="bản không có PIF"
    T_lite2="chỉ chứng thực + keybox"
    T_cpif="pif riêng, bỏ qua tải"
    T_fpauto="bật trong WebUI để tự động"
    T_fp_get="đang lấy fingerprint..."
    T_fp_fb="đang thử cách dự phòng"
    T_fp_ok="fingerprint ổn"
    T_fp_cur="fingerprint đã mới nhất"
    T_fp_off="đã đặt fingerprint (ngoại tuyến)"
    T_fp_fail="fingerprint thất bại"
    T_unk="không rõ"
    T_zend="vẫn chưa có Zygisk, xem ở trên"
    T_done="xong"
    T_desc="Mọi thứ cần cho Strong Play Integrity trong một module"
    T_descl="Bản Lite, không kèm PIF: chứng thực phần cứng và keybox tự động cập nhật"
    T_hints="chỉ DEVICE màu xanh?|cài lại checker từ Play Store
chỉ BASIC màu xanh?|thử bluejay, cubs hoặc tangorpro
có BASIC, DEVICE, thiếu STRONG?|keybox bị chặn, chọn cái khác
tất cả đều đỏ?|keybox bị thu hồi, chọn cái khác
không có keybox mới?|chỉ còn cách chờ
kiểm tra không cần ứng dụng?|WebUI > Khắc phục
đừng dùng Shamiko, đã lỗi thời|Zygisk Next tự ẩn được root
cần keybox khác?|WebUI > Keybox riêng
ứng dụng vẫn phát hiện?|WebUI > Ứng dụng mục tiêu, đánh dấu
keybox riêng cho một ứng dụng?|WebUI > Ứng dụng mục tiêu
muốn Pixel khác?|WebUI > Nâng cao > Beta
báo khi mất STRONG?|WebUI > Thông báo trạng thái
kiểm tra quá dày hay quá thưa?|WebUI > Khoảng kiểm tra
không gì hoạt động?|gỡ các module khác rồi thử lại
có gì đó không chạy?|WebUI > Khắc phục
cần trợ giúp?|WebUI > Thu thập nhật ký, rồi gửi" ;;
ar)
    # joined and in the order it is seen: Magisk shows Action in a terminal, which does neither
    T_z1="STRONG ﺢﺠﻨﻳ ﻦﻟ ،Zygisk ﺪﺟﻮﻳ ﻻ"
    T_z2="ﻻﻭﺃ Zygisk Next ﺖﺒﺛ"
    T_z3="(Zygisk ﻦﻣ ﻯﺮﺧﺃ ﺔﺨﺴﻧ ﻱﺃ ﻭﺃ)"
    T_z4="Action ﻂﻐﺿﺍ ﻢﺛ ﻞﻴﻐﺸﺘﻟﺍ ﺪﻋﺃ"
    T_e2="ﺓﺪﺣﻮﻟﺍ ﺖﻴﺒﺜﺗ ﺪﻋﺃ ،ﻒﻟﺎﺗ ﺖﻴﺒﺜﺘﻟﺍ"
    T_init="...ﺀﺪﺒﻟﺍ ﺭﺎﺟ"
    T_apps="ﻖﻴﺒﻄﺗ"
    T_ckb="ﺹﺎﺧ keybox"
    T_match="ﻖﺑﺎﻄﻳ"
    T_auto="ﻲﺋﺎﻘﻠﺘﻟﺍ ﻊﺿﻮﻠﻟ WebUI ﻦﻣ ﻪﻠﻄﻋ"
    T_ckb_no="ﺹﺎﺧ keybox ﺭﺎﻴﺘﺧﺍ ﻢﺘﻳ ﻢﻟ"
    T_kb_chk="...keybox ﺺﺤﻓ ﺭﺎﺟ"
    T_net1="keybox ﻝﺰﻨﻳ ﻢﻟ ،ﺖﻧﺮﺘﻧﺇ ﺪﺟﻮﻳ ﻻ"
    T_net2="ﺍﺩﺪﺠﻣ ﻂﻐﺿﺍﻭ ﺖﻧﺮﺘﻧﻹﺎﺑ ﻞﺼﺗﺍ"
    T_kb_new="ﺪﻳﺪﺟ keybox"
    T_ok="ﺪﻴﺟ"
    T_kb_fail="keybox ﻞﻳﺰﻨﺗ ﻞﺸﻓ"
    T_srv1="ﻲﻟﺎﺤﻟﺍ ﻲﻘﺑ ،ﻡﺩﺎﺨﻠﻟ ﻝﻮﺻﻮﻟﺍ ﺭﺬﻌﺗ"
    T_srv2="ﺪﻌﺑ keybox ﻻ ،ﻡﺩﺎﺨﻠﻟ ﻝﻮﺻﻮﻟﺍ ﺭﺬﻌﺗ"
    T_kb_na="ﺡﺎﺘﻣ ﺮﻴﻏ keybox ﻞﻳﺰﻨﺗ"
    T_sync="ﻊﻣ ﺔﻨﻣﺍﺰﻤﻟﺍ ﺖﻤﺗ"
    T_mfr=":ﺎﻬﻨﻋ ﻎﻠﺒﻤﻟﺍ ﺔﻛﺮﺸﻟﺍ"
    T_fpset=":ﻦﻣ fingerprint ﻂﺒﺿﺍ"
    T_lite1="PIF ﻥﻭﺪﺑ ﺔﺨﺴﻧ"
    T_lite2="ﻂﻘﻓ keybox + ﻖﻳﺪﺼﺘﻟﺍ"
    T_cpif="ﻞﻳﺰﻨﺘﻟﺍ ﻲﻄﺨﺗ ﻢﺗ ،ﺹﺎﺧ pif"
    T_fpauto="ﻲﺋﺎﻘﻠﺘﻟﺍ ﻊﺿﻮﻠﻟ WebUI ﻦﻣ ﻪﻠﻌﻓ"
    T_fp_get="...fingerprint ﺐﻠﺟ ﺭﺎﺟ"
    T_fp_fb="ﻞﻳﺪﺒﻟﺍ ﺔﺑﺮﺠﺗ ﺭﺎﺟ"
    T_fp_ok="ﺪﻴﺟ fingerprint"
    T_fp_cur="ﺙﺪﺤﻣ fingerprint"
    T_fp_off="(ﻝﺎﺼﺗﺍ ﻥﻭﺩ) fingerprint ﻂﺒﺿ ﻢﺗ"
    T_fp_fail="fingerprint ﻞﺸﻓ"
    T_unk="ﻑﻭﺮﻌﻣ ﺮﻴﻏ"
    T_zend="ﻩﻼﻋﺃ ﺮﻈﻧﺍ ،ﺪﻌﺑ Zygisk ﺪﺟﻮﻳ ﻻ"
    T_done="ﻢﺗ"
    T_desc="كل ما تحتاجه في وحدة واحدة لاجتياز Strong Play Integrity"
    T_descl="نسخة خفيفة: تصديق العتاد مع تحديث تلقائي للمفاتيح، بدون PIF"
    T_hints="؟ﺮﻀﺧﺃ ﻂﻘﻓ DEVICE|Play Store ﻦﻣ ﺺﺣﺎﻔﻟﺍ ﺖﻴﺒﺜﺗ ﺪﻋﺃ
؟ﺮﻀﺧﺃ ﻂﻘﻓ BASIC|tangorpro ﻭﺃ cubs ﻭﺃ bluejay ﺏﺮﺟ
؟STRONG ﻥﻭﺪﺑ DEVICE ﻭ BASIC|ﻩﺮﻴﻏ ﺮﺘﺧﺍ ،ﺭﻮﻈﺤﻣ keybox
؟ﺮﻤﺣﺃ ﻞﻜﻟﺍ|ﻩﺮﻴﻏ ﺮﺘﺧﺍ ،ﻰﻐﻠﻣ keybox
؟ﺪﻳﺪﺟ keybox ﺪﺟﻮﻳ ﻻ|ﺭﺎﻈﺘﻧﻻﺍ ﻯﻮﺳ ﻞﺣ ﻻ
؟ﻖﻴﺒﻄﺗ ﻥﻭﺪﺑ ﺺﺤﻔﻟﺍ|ﻞﻛﺎﺸﻤﻟﺍ ﻞﺣ < WebUI
ﻢﻳﺪﻗ ﻮﻬﻓ Shamiko ﻡﺪﺨﺘﺴﺗ ﻻ|ﻪﺴﻔﻨﺑ ﺕﻭﺮﻟﺍ ﻲﻔﺨﻳ Zygisk Next
؟ﺮﺧﺁ keybox ﺝﺎﺘﺤﺗ|ﺹﺎﺧ keybox < WebUI
؟ﺎﺌﻴﺷ ﻒﺸﺘﻜﻳ ﻝﺍﺯ ﺎﻣ ﻖﻴﺒﻄﺗ|ﻩﺩﺪﺣ ،ﺔﻓﺪﻬﺘﺴﻤﻟﺍ ﺕﺎﻘﻴﺒﻄﺘﻟﺍ < WebUI
؟ﺪﺣﺍﻭ ﻖﻴﺒﻄﺘﻟ ﺹﺎﺧ keybox|ﺔﻓﺪﻬﺘﺴﻤﻟﺍ ﺕﺎﻘﻴﺒﻄﺘﻟﺍ < WebUI
؟ﺮﺧﺁ Pixel ﺪﻳﺮﺗ|Beta < ﻡﺪﻘﺘﻣ < WebUI
؟STRONG ﻥﺍﺪﻘﻓ ﺪﻨﻋ ﻪﻴﺒﻨﺗ|ﺔﻟﺎﺤﻟﺍ ﺭﺎﻌﺷﺇ < WebUI
؟ﻞﻴﻠﻗ ﻭﺃ ﺮﻴﺜﻛ ﺺﺤﻔﻟﺍ|ﻞﻛ ﻖﻘﺤﺘﻟﺍ < WebUI
؟ﻞﻤﻌﻳ ﺀﻲﺷ ﻻ|ﺔﻟﻭﺎﺤﻤﻟﺍ ﺪﻋﺃﻭ ﻯﺮﺧﻷﺍ ﺕﺍﺪﺣﻮﻟﺍ ﻝﺯﺃ
؟ﻞﻤﻌﻳ ﻻ ﺀﻲﺷ|ﻞﻛﺎﺸﻤﻟﺍ ﻞﺣ < WebUI
؟ﺓﺪﻋﺎﺴﻤﻟﺍ ﺐﻠﻄﺗ|ﺎﻬﻠﺳﺭﺃﻭ ﺕﻼﺠﺴﻟﺍ ﻊﻤﺟ < WebUI" ;;
zh)
    T_z1="未找到 Zygisk，无法通过 STRONG"
    T_z2="请先安装 Zygisk Next"
    T_z3="（或其他 Zygisk 分支）"
    T_z4="重启后再次点击 Action"
    T_e2="安装损坏，请重新刷入模块"
    T_init="正在初始化..."
    T_apps="个应用"
    T_ckb="自定义 keybox"
    T_match="匹配"
    T_auto="在 WebUI 中关闭以恢复自动"
    T_ckb_no="未设置自定义 keybox"
    T_kb_chk="正在检查 keybox..."
    T_net1="无网络，未获取 keybox"
    T_net2="联网后再次点击"
    T_kb_new="新 keybox"
    T_ok="正常"
    T_kb_fail="获取 keybox 失败"
    T_srv1="无法连接服务器，保留当前"
    T_srv2="无法连接服务器，暂无 keybox"
    T_kb_na="无法获取 keybox"
    T_sync="已同步:"
    T_mfr="上报的厂商:"
    T_fpset="设置指纹:"
    T_lite1="不含 PIF 的版本"
    T_lite2="仅认证 + keybox"
    T_cpif="自定义 pif，跳过获取"
    T_fpauto="在 WebUI 中开启以恢复自动"
    T_fp_get="正在获取指纹..."
    T_fp_fb="正在尝试备用方案"
    T_fp_ok="指纹正常"
    T_fp_cur="指纹已是最新"
    T_fp_off="已设置指纹（离线）"
    T_fp_fail="指纹获取失败"
    T_unk="未知"
    T_zend="仍无 Zygisk，见上方"
    T_done="完成"
    T_desc="一个模块，搞定 Strong Play Integrity 所需的一切"
    T_descl="Lite 版，不含 PIF：提供硬件认证，keybox 自动更新"
    T_hints="检测器只有 DEVICE 变绿？|从 Play 商店重新安装它
只有 BASIC 变绿？|试试 bluejay、cubs、tangorpro
有 BASIC 和 DEVICE，无 STRONG？|keybox 被封，换一个
全是红色？|keybox 已吊销，换一个
没有新的 keybox？|只能等待新的
不用检测应用来检查？|WebUI > 故障排除
别用 Shamiko，已过时|Zygisk Next 自带隐藏 root
需要其他 keybox？|WebUI > 自定义 keybox
仍有应用检测到？|WebUI > 目标应用，勾选它
某个应用要单独的 keybox？|WebUI > 目标应用
想换其他 Pixel 指纹？|WebUI > 高级 > Beta
STRONG 掉了想收到通知？|WebUI > 状态通知
检查太频繁或太少？|WebUI > 检查间隔
完全不起作用？|移除其他模块后重试
有问题？|WebUI > 故障排除
需要帮助？|WebUI > 收集日志并发送" ;;
ja)
    T_z1="Zygiskなし、STRONGは通りません"
    T_z2="先にZygisk Nextを導入"
    T_z3="（他のZygiskフォークでも可）"
    T_z4="再起動してActionを再度タップ"
    T_e2="導入が破損、再フラッシュを"
    T_init="初期化中..."
    T_apps="個のアプリ"
    T_ckb="独自のkeybox"
    T_match="一致:"
    T_auto="自動に戻すにはWebUIでオフ"
    T_ckb_no="独自のkeyboxが未設定"
    T_kb_chk="keyboxを確認中..."
    T_net1="ネットなし、keybox未取得"
    T_net2="接続して再度タップ"
    T_kb_new="新しいkeybox"
    T_ok="OK"
    T_kb_fail="keyboxの取得に失敗"
    T_srv1="サーバー不通、現在のものを維持"
    T_srv2="サーバー不通、keyboxなし"
    T_kb_na="keyboxを取得できません"
    T_sync="同期済み:"
    T_mfr="報告するメーカー:"
    T_fpset="フィンガープリントの設定:"
    T_lite1="PIFなしのビルド"
    T_lite2="認証 + keyboxのみ"
    T_cpif="独自のpif、取得を省略"
    T_fpauto="自動に戻すにはWebUIでオン"
    T_fp_get="フィンガープリントを取得中..."
    T_fp_fb="代替手段を試行中"
    T_fp_ok="フィンガープリントOK"
    T_fp_cur="フィンガープリントは最新"
    T_fp_off="フィンガープリント設定（圏外）"
    T_fp_fail="フィンガープリント失敗"
    T_unk="不明"
    T_zend="Zygiskがまだありません、上を参照"
    T_done="完了"
    T_desc="Strong Play Integrityに必要なものを、これ1つに"
    T_descl="PIFを含まないLite版。ハードウェア認証とkeyboxの自動更新に対応"
    T_hints="DEVICEだけ緑？|チェッカーをPlayから再導入
BASICだけ緑？|bluejay、cubs、tangorproを試す
STRONGだけ通らない？|keyboxがBAN、別のものを選択
全部赤？|keyboxが失効、別のものを選択
新しいkeyboxがない？|待つしかありません
アプリなしで確認？|WebUI > 問題解決
Shamikoは古いので不要|Zygisk Nextがrootを隠します
別のkeyboxが必要？|WebUI > 独自のkeybox
まだ検出するアプリがある？|WebUI > 対象アプリで選択
アプリ専用のkeybox？|WebUI > 対象アプリ
別のPixelを使う？|WebUI > 詳細設定 > Beta
STRONG喪失を通知？|WebUI > ステータス通知
確認が多い、または少ない？|WebUI > チェック間隔
何も動かない？|他のモジュールを外して再試行
うまく動かない？|WebUI > 問題解決
サポートが必要？|WebUI > ログを収集して送信" ;;
ko)
    T_z1="Zygisk 없음, STRONG 통과 불가"
    T_z2="먼저 Zygisk Next를 설치하세요"
    T_z3="(또는 다른 Zygisk 포크)"
    T_z4="재부팅 후 Action을 다시 누르세요"
    T_e2="설치 손상, 모듈을 다시 플래시"
    T_init="초기화 중..."
    T_apps="개 앱"
    T_ckb="사용자 keybox"
    T_match="일치:"
    T_auto="자동으로 하려면 WebUI에서 끄기"
    T_ckb_no="사용자 keybox가 없음"
    T_kb_chk="keybox 확인 중..."
    T_net1="인터넷 없음, keybox 못 받음"
    T_net2="연결 후 다시 누르세요"
    T_kb_new="새 keybox"
    T_ok="정상"
    T_kb_fail="keybox 받기 실패"
    T_srv1="서버 연결 불가, 기존 것 유지"
    T_srv2="서버 연결 불가, keybox 없음"
    T_kb_na="keybox를 받을 수 없음"
    T_sync="동기화됨:"
    T_mfr="보고되는 제조사:"
    T_fpset="지문 설정 위치:"
    T_lite1="PIF 없는 빌드"
    T_lite2="인증 + keybox만"
    T_cpif="사용자 pif, 받기 생략"
    T_fpauto="자동으로 하려면 WebUI에서 켜기"
    T_fp_get="지문 가져오는 중..."
    T_fp_fb="대체 방법 시도 중"
    T_fp_ok="지문 정상"
    T_fp_cur="지문이 최신임"
    T_fp_off="지문 설정됨 (오프라인)"
    T_fp_fail="지문 실패"
    T_unk="알 수 없음"
    T_zend="아직 Zygisk 없음, 위를 보세요"
    T_done="완료"
    T_desc="Strong Play Integrity에 필요한 모든 것을 모듈 하나에"
    T_descl="PIF가 없는 Lite 버전: 하드웨어 인증과 keybox 자동 업데이트"
    T_hints="DEVICE만 초록색?|Play 스토어에서 다시 설치
BASIC만 초록색?|bluejay, cubs, tangorpro 시도
STRONG만 안 되나요?|keybox 차단됨, 다른 것 선택
모두 빨간색?|keybox 폐기됨, 다른 것 선택
새 keybox가 없나요?|기다리는 수밖에 없음
검사 앱 없이 확인?|WebUI > 문제 해결
Shamiko는 오래됨, 쓰지 마세요|Zygisk Next가 root를 숨김
다른 keybox가 필요한가요?|WebUI > 사용자 keybox
앱이 아직 감지하나요?|WebUI > 대상 앱에서 체크
한 앱만 다른 keybox?|WebUI > 대상 앱
다른 Pixel 지문?|WebUI > 고급 > Beta
STRONG이 풀리면 알림?|WebUI > 상태 알림
너무 자주 또는 드물게 확인?|WebUI > 확인 간격
아무것도 안 되나요?|다른 모듈 제거 후 재시도
문제가 있나요?|WebUI > 문제 해결
도움이 필요한가요?|WebUI > 로그 수집 후 전송" ;;
hi)
    T_z1="Zygisk नहीं मिला, STRONG नहीं होगा"
    T_z2="पहले Zygisk Next इंस्टॉल करें"
    T_z3="(या कोई और Zygisk फोर्क)"
    T_z4="रीबूट करके Action फिर दबाएँ"
    T_e2="इंस्टॉल खराब, मॉड्यूल फिर फ्लैश करें"
    T_init="शुरू हो रहा है..."
    T_apps="ऐप्स"
    T_ckb="अपना keybox"
    T_match="मेल खाता है:"
    T_auto="ऑटो के लिए WebUI में बंद करें"
    T_ckb_no="अपना keybox सेट नहीं है"
    T_kb_chk="keybox की जाँच..."
    T_net1="इंटरनेट नहीं, keybox नहीं मिला"
    T_net2="कनेक्ट करके फिर दबाएँ"
    T_kb_new="नया keybox"
    T_ok="ठीक"
    T_kb_fail="keybox लाना विफल"
    T_srv1="सर्वर नहीं मिला, पुराना रखा"
    T_srv2="सर्वर नहीं मिला, keybox नहीं है"
    T_kb_na="keybox लाना उपलब्ध नहीं"
    T_sync="सिंक हुआ:"
    T_mfr="बताया गया ब्रांड:"
    T_fpset="fingerprint यहाँ चुनें:"
    T_lite1="बिना PIF वाला बिल्ड"
    T_lite2="केवल attestation + keybox"
    T_cpif="अपना pif, डाउनलोड नहीं"
    T_fpauto="ऑटो के लिए WebUI में चालू करें"
    T_fp_get="fingerprint लाया जा रहा है..."
    T_fp_fb="दूसरा तरीका आज़मा रहे हैं"
    T_fp_ok="fingerprint ठीक"
    T_fp_cur="fingerprint नवीनतम है"
    T_fp_off="fingerprint सेट (ऑफ़लाइन)"
    T_fp_fail="fingerprint विफल"
    T_unk="अज्ञात"
    T_zend="Zygisk अभी नहीं है, ऊपर देखें"
    T_done="पूरा हुआ"
    T_desc="Strong Play Integrity के लिए ज़रूरी सब कुछ, एक ही मॉड्यूल में"
    T_descl="बिना PIF वाला Lite वर्शन: हार्डवेयर attestation और अपने आप अपडेट होने वाला keybox"
    T_hints="केवल DEVICE हरा?|चेकर Play Store से फिर लगाएँ
केवल BASIC हरा?|bluejay, cubs या tangorpro आज़माएँ
BASIC और DEVICE, STRONG नहीं?|keybox बैन है, नया चुनें
सब लाल है?|keybox रद्द है, नया चुनें
नया keybox नहीं है?|बस इंतज़ार करना होगा
बिना चेकर ऐप के जाँच?|WebUI > समाधान
Shamiko पुराना है, न लगाएँ|Zygisk Next खुद root छिपाता है
दूसरा keybox चाहिए?|WebUI > अपना keybox
कोई ऐप अब भी पकड़ रहा है?|WebUI > लक्ष्य ऐप्स, टिक करें
एक ऐप के लिए अलग keybox?|WebUI > लक्ष्य ऐप्स
दूसरा Pixel चाहिए?|WebUI > उन्नत > Beta
STRONG जाने पर सूचना?|WebUI > स्थिति सूचना
जाँच बहुत ज़्यादा या कम?|WebUI > हर बार जाँच
कुछ भी काम नहीं करता?|बाकी मॉड्यूल हटाकर देखें
कुछ काम नहीं कर रहा?|WebUI > समाधान
मदद चाहिए?|WebUI > लॉग एकत्र करें, भेजें" ;;
esac
