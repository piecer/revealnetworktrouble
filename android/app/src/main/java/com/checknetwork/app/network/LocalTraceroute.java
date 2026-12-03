package com.checknetwork.app.network;

import java.net.URI;
import java.net.URISyntaxException;
import java.net.InetAddress;
import java.net.Inet6Address;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Bounded on-device UDP route production. No reverse DNS or enrichment. */
final class LocalTraceroute {
    private static final int MAX_TTL=30;
    private static final int MAX_PROBE_WAIT_MS=250;
    private static final int FIRST_PORT=33434,LAST_PORT=63433;
    @FunctionalInterface interface Probe {
        NativeTraceProbe.Observation probe(InetAddress address,int port,int ttl,int timeoutMs,
            AtomicBoolean cancelled);
    }
    private static final AtomicInteger PORTS=new AtomicInteger(FIRST_PORT-1);
    private LocalTraceroute() {}

    static void run(JSONObject result,InetAddress destination,int count,long deadline,
                    AtomicBoolean stopped,Probe probe) throws JSONException {
        JSONArray attempts=new JSONArray();
        JSONObject representative=null;
        boolean degraded=false;
        int reachedCount=0,unreachedCount=0,executionFailed=0,timedOut=0,cancelled=0;
        for(int attempt=1;attempt<=count;attempt++) {
            long now=System.nanoTime();
            // DNS already spent part of this same target budget. Fast attempts
            // leave their unused share for later attempts; no deadline is reset.
            long attemptDeadline=now+Math.max(0,deadline-now)/(count-attempt+1);
            String error="";
            StringBuilder metadata=new StringBuilder();
            int nonce=0,tuple=0,none=0;
            String previous="attempt-"+attempt+"-ttl-0";
            JSONArray nodes=new JSONArray().put(new JSONObject()
                .put("id",previous).put("hop",0).put("address","local").put("status","healthy"));
            JSONArray links=new JSONArray();
            boolean reached=false,gap=false,previousUnknown=false;
            for(int ttl=1;ttl<=MAX_TTL;ttl++) {
                long left=attemptDeadline-System.nanoTime();
                if(left<1_000_000||stopped.get()||Thread.currentThread().isInterrupted()) {
                    error=((stopped.get()&&System.nanoTime()<deadline)||Thread.currentThread().isInterrupted())?"cancelled":"timeout";break;
                }
                int port=PORTS.updateAndGet(value->value==LAST_PORT?FIRST_PORT:value+1);
                NativeTraceProbe.Observation observation=probe.probe(destination,port,ttl,(int)Math.min(MAX_PROBE_WAIT_MS,left/1_000_000),stopped);
                switch(observation.correlation()) {case NONCE->nonce++;case KERNEL_TUPLE->tuple++;case NONE->none++;}
                metadata.append(" ttl=").append(ttl).append(':').append(observation.status())
                    .append(",o=").append(observation.origin()).append(",t=").append(observation.type()).append(",c=").append(observation.code())
                    .append(",e=").append(observation.errno()).append(",s=").append(observation.scopeId())
                    .append(",q=").append(observation.quotedBytes()).append(',').append(observation.correlation()).append(';');
                boolean unknown=observation.status()==NativeTraceProbe.Status.TIMEOUT;
                boolean unreachable=observation.status()==NativeTraceProbe.Status.UNREACHABLE;
                if(!unknown&&!unreachable&&observation.status()!=NativeTraceProbe.Status.REACHED&&observation.status()!=NativeTraceProbe.Status.HOP) {
                    // A native per-probe deadline may expire during setup,
                    // before the attempt deadline. It is not a silent sent hop.
                    if(observation.status()==NativeTraceProbe.Status.NOT_SENT||System.nanoTime()>=attemptDeadline)error="timeout";
                    else if(observation.status()==NativeTraceProbe.Status.CANCELLED)error="cancelled";
                    else if(observation.status()==NativeTraceProbe.Status.UNSUPPORTED&&attempt==1&&ttl==1) {
                        result.put("status","unreachable").put("error_code","traceroute_unavailable")
                            .put("message","UDP traceroute capability is unavailable; destination reachability was not tested.");return;
                    }else error="traceroute_failed";
                    break;
                }
                // IDs are opaque and target-scoped. Keep both attempt and TTL,
                // but avoid repeating their labels in every node/link endpoint:
                // the full envelope also serializes a representative topology.
                String id=attempt+":"+ttl;
                JSONObject node=new JSONObject().put("id",id).put("hop",ttl).put("status",unknown?"unknown":unreachable?"failure":"healthy");
                if(!unknown)node.put("address",observation.address()).put("latency_ms",observation.rttNanos()/1_000_000.0);
                nodes.put(node);
                links.put(new JSONObject().put("from",previous).put("to",id).put("status",unknown||previousUnknown?"unknown":unreachable?"failure":"healthy"));
                previous=id;previousUnknown=unknown;gap|=unknown;
                reached=observation.status()==NativeTraceProbe.Status.REACHED;
                // Retain an already received observation, but late completion
                // is diagnostic-only, never an eligible completed route.
                if(System.nanoTime()>=attemptDeadline){error="timeout";break;}
                if(stopped.get()||Thread.currentThread().isInterrupted()){error="cancelled";break;}
                if(reached||unreachable)break;
            }
            JSONObject topology=new JSONObject().put("reached",reached).put("nodes",nodes).put("links",links);
            JSONObject item=new JSONObject().put("attempt",attempt)
                .put("status",!error.isEmpty()||!reached?"unreachable":gap?"degraded":"healthy");
            item.put("message","UDP on device default network; ECMP and late tuple reuse can change routes. Correlation is not authentication. "
                +"NONCE="+nonce+" KERNEL_TUPLE="+tuple+" NONE="+none+"; "
                +(error.isEmpty()?"Completed bounded attempt. ":"Diagnostic-only incomplete attempt: "+error+". Increase timeout within request limits for longer routes. ")
                +"Metadata: o=origin,t=type,c=code,e=errno,s=scope,q=quoted bytes."+metadata);
            if(nodes.length()>1||error.isEmpty())item.put("topology",topology);
            if(!error.isEmpty()) {
                item.put("error_code",error);executionFailed++;
                if(error.equals("timeout"))timedOut++;
                if(error.equals("cancelled"))cancelled++;
            }else {
                if(reached)reachedCount++;else unreachedCount++;
                degraded|=gap;
                // Match the Go producer: only completed attempts can represent
                // a target, promoting the first reached completed route.
                if(representative==null||!representative.getBoolean("reached")&&reached)representative=topology;
            }
            attempts.put(item);
        }
        result.put("status",reachedCount==0?"unreachable":degraded||reachedCount<count?"degraded":"healthy").put("details",new JSONObject().put("attempts",attempts)
            .put("attempts_total",count).put("attempts_reached",reachedCount).put("attempts_failed",count-reachedCount).put("attempts_unreached",unreachedCount)
            .put("attempts_execution_failed",executionFailed).put("attempts_timed_out",timedOut).put("attempts_cancelled",cancelled).put("topology",representative));
        if(reachedCount==0)result.put("error_code",executionFailed==0?"destination_unreached":timedOut==executionFailed?"timeout":cancelled==executionFailed?"cancelled":timedOut+cancelled==0?"traceroute_failed":"traceroute_execution_incomplete");
    }

    static InetAddress select(InetAddress[] addresses) {
        for(InetAddress address:addresses) {
            byte[] bytes=address.getAddress();
            if(address.isAnyLocalAddress()||address.isMulticastAddress()
                ||Arrays.equals(bytes,new byte[]{-1,-1,-1,-1})
                ||address instanceof Inet6Address v6&&(v6.getScopeId()!=0||v6.getScopedInterface()!=null||v6.isLinkLocalAddress()||v6.isSiteLocalAddress()))
                throw new IllegalArgumentException("unsupported trace destination");
        }
        return addresses[0];
    }

    static String host(String address) {
        if(address.isEmpty()||address.contains("%"))throw new IllegalArgumentException("invalid trace target");
        for(int i=0;i<address.length();i++)
            if(address.charAt(i)<=32||address.charAt(i)>=127)throw new IllegalArgumentException("invalid trace target");
        try {
            String authority=address;
            if(address.indexOf(':')!=address.lastIndexOf(':')&&!address.startsWith("["))authority="["+address+"]";
            URI uri=new URI("probe://"+authority);
            if(uri.getHost()==null||uri.getPort()!=-1||uri.getRawUserInfo()!=null||uri.getRawFragment()!=null
                ||uri.getRawQuery()!=null||!uri.getRawPath().isEmpty()||authority.endsWith(":"))
                throw new IllegalArgumentException("invalid trace target");
            String host=uri.getHost();
            return host.startsWith("[")?host.substring(1,host.length()-1):host;
        } catch(URISyntaxException e) {throw new IllegalArgumentException("invalid trace target");}
    }
}
