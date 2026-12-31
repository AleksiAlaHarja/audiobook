<?php
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-cache, no-store, must-revalidate');

// 1. Luetaan config.yaml
$configFile = __DIR__ . '/config.yaml';
$config = [
    'sync_interval_seconds' => 1,
    'media_dir' => 'mp3',
    'fallback_title' => 'Aseta kortti lokeroon',
    'rfid' => [],
    'keys' => [
        'play' => 'PageUp',
        'stop' => 'ArrowUp',
        'rewind' => 'Home',
        'fast_forward' => '+',
        'volume_up' => 'ArrowRight',
        'volume_down' => 'PageDown',
        'prev_chapter' => 'ArrowLeft',
        'next_chapter' => 'End',
        'card_switch' => 'F4'
    ],
    'media_priority' => ['mp3', 'm4b', 'm4a', 'ogg', 'flac', 'wav', 'mp4', 'webm', 'mkv']
];

if (file_exists($configFile)) {
    $lines = file($configFile, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
    $section = null;
    $priorityList = [];

    foreach ($lines as $line) {
        $trim = trim($line);
        if ($trim === '' || $trim[0] === '#') continue;

        if (preg_match('/^([a-zA-Z0-9_]+):\s*(.*)$/', $trim, $m)) {
            $key = $m[1];
            $val = trim($m[2], " \t\n\r\0\x0B\"'");

            if ($val === '') {
                $section = $key;
            } else {
                if ($section === 'keys' && strpos($line, '  ') === 0) {
                    $config['keys'][$key] = $val;
                } else {
                    $section = null;
                    if ($key === 'sync_interval_seconds') {
                        $config[$key] = (int)$val;
                    } else {
                        $config[$key] = $val;
                    }
                }
            }
        } elseif ($section === 'media_priority' && preg_match('/^-\s*(.+)$/', $trim, $m)) {
            $priorityList[] = strtolower(trim($m[1], " \t\"'"));
        }
    }

    if (!empty($priorityList)) {
        $config['media_priority'] = $priorityList;
    }
}

// 2. Luetaan library.csv (puolipiste-eroteltu, ensimmäinen otsikkorivi ohitetaan)
$rfidMap = [];
$libraryFile = __DIR__ . '/library.csv';
if (file_exists($libraryFile) && ($handle = fopen($libraryFile, 'r')) !== false) {
    $isFirstRow = true;
    while (($data = fgetcsv($handle, 1000, ';')) !== false) {
        if ($isFirstRow) {
            $isFirstRow = false;
            continue;
        }
        if (count($data) >= 2 && trim($data[0]) !== '') {
            $rfidMap[trim($data[0])] = trim($data[1]);
        }
    }
    fclose($handle);
}
$config['rfid'] = $rfidMap;

// Apufunktio: alaviivat välilyönneiksi
function formatDisplayName($str) {
    return str_replace('_', ' ', $str);
}

// Apufunktio: tiedostomuodon prioriteetti
function getExtRank($ext, $priority) {
    $pos = array_search(strtolower($ext), $priority);
    return $pos === false ? 9999 : $pos;
}

// Apufunktio: kerää enintään rivit row 1, row 2 ja row 3 JSON-taulukosta
function extractMetaRows($jsonData) {
    if (!is_array($jsonData)) return [];
    $rows = [];
    foreach ($jsonData as $key => $val) {
        if (preg_match('/^row\s*([1-3])$/i', $key, $match) && is_string($val) && trim($val) !== '') {
            $rows[(int)$match[1]] = trim($val);
        }
    }
    if (!empty($rows)) {
        ksort($rows);
        return array_values($rows);
    }
    return [];
}

// 3. Skannataan mediatiedostot
$mediaDir = __DIR__ . '/' . $config['media_dir'];
$priority = $config['media_priority'];
$allFiles = [];
$albums = [];

if (is_dir($mediaDir)) {
    $folders = scandir($mediaDir);
    sort($folders, SORT_NATURAL | SORT_FLAG_CASE);

    foreach ($folders as $folderName) {
        if ($folderName === '.' || $folderName === '..') continue;
        $folderPath = $mediaDir . '/' . $folderName;
        if (!is_dir($folderPath)) continue;

        $entries = scandir($folderPath);
        sort($entries, SORT_NATURAL | SORT_FLAG_CASE);

        $jsonFiles = [];
        $mediaByBase = [];

        foreach ($entries as $entry) {
            if ($entry === '.' || $entry === '..') continue;
            $fullPath = $folderPath . '/' . $entry;
            if (!is_file($fullPath)) continue;

            $relPath = $config['media_dir'] . '/' . $folderName . '/' . $entry;
            $mtime = filemtime($fullPath);

            $allFiles[] = [
                'path'  => $relPath,
                'mtime' => $mtime
            ];

            $ext = strtolower(pathinfo($entry, PATHINFO_EXTENSION));
            $base = pathinfo($entry, PATHINFO_FILENAME);

            if ($ext === 'json') {
                $jsonFiles[$base] = ['path' => $relPath, 'mtime' => $mtime];
            } elseif (in_array($ext, $priority, true)) {
                if (!isset($mediaByBase[$base])) $mediaByBase[$base] = [];
                $mediaByBase[$base][] = [
                    'file'  => $relPath,
                    'base'  => $base,
                    'mtime' => $mtime,
                    'rank'  => getExtRank($ext, $priority)
                ];
            }
        }

        // Valitaan kullekin perusnimelle prioriteettilistan paras mediatiedosto
        $bestMedia = [];
        foreach ($mediaByBase as $base => $variants) {
            usort($variants, function($a, $b) { return $a['rank'] - $b['rank']; });
            $bestMedia[$base] = $variants[0];
        }

        if (!empty($bestMedia)) {
            $tracks = [];
            $albumMeta = [];

            // 1. Jos kansiosta löytyy kansion niminen .json (esim. Sinuhe_egyptilainen.json), luetaan metatiedot siitä ensin
            if (isset($jsonFiles[$folderName])) {
                $folderJsonData = json_decode(@file_get_contents(__DIR__ . '/' . $jsonFiles[$folderName]['path']), true);
                $albumMeta = extractMetaRows($folderJsonData);
            }

            foreach ($bestMedia as $base => $m) {
                $chapters = [];
                $jsonMtime = 0;
                $trackTitle = formatDisplayName($base);

                // Tarkistetaan, onko tälle mediatiedostolle samanniminen .json
                if (isset($jsonFiles[$base])) {
                    $jsonInfo = $jsonFiles[$base];
                    $jsonMtime = $jsonInfo['mtime'];
                    $jsonData = json_decode(@file_get_contents(__DIR__ . '/' . $jsonInfo['path']), true);

                    if (is_array($jsonData)) {
                        if (isset($jsonData[0])) {
                            $chapters = $jsonData;
                        } else {
                            if (isset($jsonData['title']) && is_string($jsonData['title']) && trim($jsonData['title']) !== '') {
                                $trackTitle = trim($jsonData['title']);
                            }
                            if (isset($jsonData['chapters']) && is_array($jsonData['chapters'])) {
                                $chapters = $jsonData['chapters'];
                            }

                            if (empty($albumMeta)) {
                                $albumMeta = extractMetaRows($jsonData);
                            }
                        }
                    }
                }

                $tracks[] = [
                    'title'      => $trackTitle,
                    'file'       => $m['file'],
                    'mtime'      => $m['mtime'],
                    'json_mtime' => $jsonMtime,
                    'chapters'   => $chapters
                ];
            }

            // 2. Jos metatiedot puuttuvat yhä, tarkistetaan muut kansion .json-tiedostot
            if (empty($albumMeta) && !empty($jsonFiles)) {
                foreach ($jsonFiles as $jInfo) {
                    $jData = json_decode(@file_get_contents(__DIR__ . '/' . $jInfo['path']), true);
                    $rows = extractMetaRows($jData);
                    if (!empty($rows)) {
                        $albumMeta = $rows;
                        break;
                    }
                }
            }

            // Järjestetään pääluvut otsikon mukaan aakkosjärjestykseen (luonnollinen järjestys)
            usort($tracks, function($a, $b) {
                return strnatcasecmp($a['title'], $b['title']);
            });

            $albums[$folderName] = [
                'title'  => formatDisplayName($folderName),
                'tracks' => $tracks,
                'meta'   => $albumMeta
            ];
        }
    }
}

$appMtime = max(
    file_exists(__DIR__ . '/index.html') ? filemtime(__DIR__ . '/index.html') : 0,
    file_exists(__DIR__ . '/style.css') ? filemtime(__DIR__ . '/style.css') : 0,
    file_exists(__DIR__ . '/app.js') ? filemtime(__DIR__ . '/app.js') : 0
);

echo json_encode([
    'app_mtime'     => $appMtime,
    'css_mtime'     => file_exists(__DIR__ . '/style.css') ? filemtime(__DIR__ . '/style.css') : 0,
    'js_mtime'      => file_exists(__DIR__ . '/app.js') ? filemtime(__DIR__ . '/app.js') : 0,
    'config_mtime'  => file_exists($configFile) ? filemtime($configFile) : 0,
    'library_mtime' => file_exists($libraryFile) ? filemtime($libraryFile) : 0,
    'config'        => $config,
    'files'         => $allFiles,
    'albums'        => $albums
], JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);