# PowerShell 7. Run in a new process. The script only constructs a new local
# test profile. It never selects a user profile or runs a course.
param(
 [Parameter(Mandatory)][string]$OldPackage,
 [Parameter(Mandatory)][string]$TargetPackage,
 [Parameter(Mandatory)][string]$TargetSHA256,
 [Parameter(Mandatory)][string]$HarnessRoot,
 [Parameter(Mandatory)][string]$CaseDirectory,
 [switch]$Edge
)
$ErrorActionPreference='Stop'
$src=Split-Path $PSScriptRoot
$lab=[IO.Path]::GetFullPath($CaseDirectory)
if((Split-Path $lab -Leaf) -cnotmatch '^qa-up13-[a-z0-9-]+$' -or (Test-Path -LiteralPath $lab)){throw 'Use a new qa-up13-* directory'}
$dir=Split-Path $lab
if(!(Test-Path -LiteralPath $dir -PathType Container) -or (Get-Item -LiteralPath $dir -Force).Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)){throw 'Unsafe parent path'}
$known=@{
 '4C437E53FEE983BA75D8D69F57E15F248076089F426894B2762E04E81465DD9B'='3.0.0-rc.11'
 'B95E178C61906088885829E4428DB1624B0B72DF4BE7834E88E9AA7453563DD1'='3.0.0-rc.12.1'
}
$from=$known[(Get-FileHash -LiteralPath $OldPackage).Hash]
if(!$from -or $TargetSHA256 -notmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $TargetPackage).Hash -ne $TargetSHA256){throw 'Bad input digest'}
$pkg='dsh-chaoxing-assistant'
$target='3.0.0-rc.13'
if((Get-Content "$src\package.json" -Raw | ConvertFrom-Json).version -ne $target){throw 'Use rc.13 source'}
$cli=Join-Path $HarnessRoot 'resources\runtime\cli\bin\dsh.cmd'
$priorHome=@($env:HOME,$env:USERPROFILE,$env:APPDATA,$env:LOCALAPPDATA)
$env:DSH_HOME="$lab\host"
$env:DSH_QA_APP=$HarnessRoot
$env:DSH_QA_EDGE=if($Edge){'1'}else{'0'}
$env:DSH_QA_PROFILE='web'
$env:HOME=$env:USERPROFILE="$lab\home"
$env:APPDATA="$lab\home\roaming"
$env:LOCALAPPDATA="$lab\home\local"
$env:CHAOXING_DATA_DIR="$lab\.dsh-chaoxing"
$env:CHAOXING_WORKDIR="$lab\.dsh-chaoxing-tmp"
$env:CHAOXING_QA_PROOF="$lab\proof"
$env:CHAOXING_PYDEPS_AUTO='0'
$env:NPM_CONFIG_OFFLINE=$env:PNPM_CONFIG_OFFLINE='true'
$env:NPM_CONFIG_CACHE="$lab\npm"
$env:NPM_CONFIG_IGNORE_SCRIPTS='true'
$env:NPM_CONFIG_REGISTRY='http://127.0.0.1:1/'
$env:PNPM_HOME="$lab\home\local\pnpm"
$env:TEMP=$env:TMP="$lab\temp"
$env:CI='1'
foreach($n in @('NODE_PATH','NODE_OPTIONS','DSH_PROFILE','DSH_DESKTOP_NODE_EXECUTABLE','DSH_CONFIG','CHAOXING_CDP','CHAOXING_PROFILE','DSH_TOKEN','OPENAI_API_KEY','DEEPSEEK_API_KEY','ANTHROPIC_API_KEY','NPM_TOKEN','NODE_AUTH_TOKEN')){[Environment]::SetEnvironmentVariable($n,$null,'Process')}
[void](New-Item -ItemType Directory -Path $lab)
foreach($sub in @('host','home','home\roaming','home\local','temp','npm','.dsh-chaoxing','.dsh-chaoxing-tmp','proof','stage','probe','only-legacy-manifest')){
 [void][IO.Directory]::CreateDirectory((Join-Path $lab $sub))
}
function Confirm-Step([string]$label){if($LASTEXITCODE -ne 0){throw "$label failed ($LASTEXITCODE)"}}
function Set-FixtureText([string]$rel,[string]$content){[IO.File]::WriteAllText((Join-Path $lab $rel),$content)}
$old="$lab\stage\$pkg-$from.tgz"
$tgz="$lab\stage\$pkg-$target.tgz"
Copy-Item -LiteralPath $OldPackage -Destination $old
Copy-Item -LiteralPath $TargetPackage -Destination $tgz
Copy-Item -LiteralPath "$PSScriptRoot\upgrade-probe.mjs" -Destination "$lab\probe\probe.mjs"
Set-FixtureText 'probe\package.json' '{"name":"cx-sandbox-probe","version":"1.0.0","main":"probe.mjs","type":"module"}'
Set-FixtureText 'only-legacy-manifest\package.json' '{"name":"@local/chaoxing-assistant","version":"2.4.10","type":"module","main":"index.js","dsh":{"bundle":{"patch":"./cordis.patch.yml"}}}'
Set-FixtureText 'only-legacy-manifest\index.js' 'throw Error("forbidden legacy fixture")'
Set-FixtureText 'only-legacy-manifest\cordis.patch.yml' @'
- insert:
    - id: chaoxing-assistant
      name: "@local/chaoxing-assistant"
      config:
        autoStart: false
        legacyBridge: false
        pythonDeps:
          autoInstall: false
'@
Set-FixtureText 'host\.upgrade-qa.json' (@{type='synthetic-only';from=$from;sha256=$TargetSHA256}|ConvertTo-Json -Compress)
$env:DSH_QA_SEED="$env:CHAOXING_DATA_DIR\state.json"
Set-Location -LiteralPath $lab
node --input-type=module -e "import fs from 'node:fs';import {createHash} from 'node:crypto';const hash=v=>createHash('sha256').update(v).digest('hex');const key=hash('default');const d={version:1,fixture:'rc13-qa',accounts:{},courses:{},works:{},answers:{},scans:{},notes:{},videoRates:{[key]:2},workPolicies:{[key]:'auto'},workReports:{[hash(JSON.stringify('default'))]:[{id:'a'.repeat(64),status:'unknown',count:25,title:'held',course:'synthetic',at:'2026-12-17T00:00:00Z',low:[]}]},auto:{phase:'stopped',account:'default',queue:[],results:[],stats:{live:false}}};fs.writeFileSync(process.env.DSH_QA_SEED,JSON.stringify(d),{flag:'wx'})"
Confirm-Step 'synthetic seed'
$before=(Get-FileHash -LiteralPath $env:DSH_QA_SEED).Hash
$ver=& $cli --version
Confirm-Step 'version'
Write-Output "Host $ver, source $from -> $target"
& $cli --profile web --dump-default-config *> "$lab\init.log"
Confirm-Step 'profile'
& $cli plugin --profile web add -w $old --offline --ignore-scripts *> "$lab\install.log"
Confirm-Step 'old bundle'
$web="$lab\host\profiles\web"
$installed=Join-Path $web "node_modules\$pkg"
$manifest=Get-Content "$web\package.json" -Raw | ConvertFrom-Json -AsHashtable
if($manifest.dsh.profile.bundles -notcontains $pkg -or (Get-Content "$installed\package.json" -Raw|ConvertFrom-Json).version -ne $from){throw 'initial profile mismatch'}
$manifest.dependencies['cx-sandbox-probe']='link:../../../probe'
$manifest.dependencies['@local/chaoxing-assistant']='link:../../../only-legacy-manifest'
Set-FixtureText 'host\profiles\web\package.json' ($manifest|ConvertTo-Json -Depth 15)
& $cli plugin --profile web install --offline --no-frozen-lockfile --ignore-scripts *> "$lab\fixture-install.log"
Confirm-Step 'offline fixtures'
Set-FixtureText 'host\profiles\web\cordis.patch.yml' @'
- id: chaoxing-assistant
  config:
    autoStart: false
    autoResumeMinutes: 0
    autoRepeatMinutes: 0
    legacyBridge: false
    pythonDeps:
      autoInstall: false
    auto:
      dryRun: true
      autoSubmit: false
    cleanup:
      enabled: false
- insert:
    - id: cx-sandbox-probe
      name: cx-sandbox-probe
'@
$env:HOME,$env:USERPROFILE,$env:APPDATA,$env:LOCALAPPDATA=$priorHome
node "$PSScriptRoot\upgrade-host.cjs" *> "$lab\hot-ui.txt"
Confirm-Step 'hot upgrade'
$env:HOME=$env:USERPROFILE="$lab\home"
$env:APPDATA="$lab\home\roaming"
$env:LOCALAPPDATA="$lab\home\local"
node "$PSScriptRoot\upgrade-entry.mjs" *> "$lab\cold.txt"
Confirm-Step 'cold reload'
if((Get-FileHash -LiteralPath $env:DSH_QA_SEED).Hash -ne $before){throw 'state changed'}
$files=Get-ChildItem -LiteralPath $installed -File -Force -Recurse
foreach($f in $files){
 $rel=[IO.Path]::GetRelativePath($installed,$f.FullName)
 if((Get-FileHash -LiteralPath $f.FullName).Hash -ne (Get-FileHash -LiteralPath "$src\$rel").Hash){throw "file mismatch $rel"}
}
$result=@{host=$ver;from=$from;target=$target;targetSHA256=$TargetSHA256;before=$before;after=(Get-FileHash -LiteralPath $env:DSH_QA_SEED).Hash;files=$files.Count;browser=if($Edge){'Edge'}else{'Chrome'};passed=$true}
Set-FixtureText 'summary.json' ($result|ConvertTo-Json)
Get-Content "$lab\hot-ui.txt","$lab\cold.txt" | Where-Object {$_ -notmatch 'https?:|token=|auth='}
Write-Output "Verified $($files.Count) files after upgrade, synthetic state unchanged"
